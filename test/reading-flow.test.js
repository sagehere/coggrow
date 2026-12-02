import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { ageBand, dayKey, maxTrainingAge } from '../rules.js';
import { overlaps } from '../reading.js';

test('age ranges include the whole eighteenth year and detect passages with replaced names',()=>{
  const expected=[[96,'8-9'],[119,'8-9'],[120,'10-12'],[155,'10-12'],[156,'13-15'],[191,'13-15'],[192,'16-18'],[227,'16-18'],[228,'adult']];
  for(const [months,id] of expected) assert.equal(ageBand(months).id,id);
  assert.equal(maxTrainingAge,227);
  const original={passage:'下雨前，小禾把刚画好的画收进柜子，等雨停后才把画取出来。'};
  assert.equal(overlaps(original,{passage:'下雨前，小红把刚画好的画收进柜子，等雨停后才把画取出来！'}),true);
  assert.equal(overlaps(original,{passage:'大家走进天文馆，看讲解员演示月球运行。'}),false);
});

function mockModel() {
  let id=0;
  const options=['甲组','乙组','丙组','丁组'];
  globalThis.fetch=async (url,init)=>{
    const request=JSON.parse(init.body);
    const input=JSON.parse(request.messages[1].content);
    if(request.messages[0].content.startsWith('独立审阅')){
      const unsuitable=input.passage.startsWith('双解样本');
      const evidence=input.passage.slice(0,9);
      return Response.json({choices:[{message:{content:JSON.stringify({
        suitable:true,unique:!unsuitable,answerIndex:input.options.indexOf(options[0]),evidence
      })}}]});
    }
    id++;
    if(input.grade===11) return new Response('',{status:429});
    const number=id;
    const length=input.minimum+8;
    const prefix=id===1?'双解样本':input.age;
    const corpus=Array.from({length},(_,i)=>String.fromCodePoint(0x4e00+((i+1)*(i+number*97)+number*127)%6500)).join('');
    const passage=prefix+corpus+'。';
    return Response.json({choices:[{message:{content:JSON.stringify({
      passage,scenario:'合成测试编号为'+number+'的因果关系',prompt:'哪个小组符合材料？',options,evidence:passage.slice(0,9),
      explanation:'原文给出了判断需要的条件和有效信息。',hint:'找出限制条件。'
    })}}]});
  };
}

test('fresh reading via scheduled and library starts, parallel requests, moderation, and age limit', {timeout:20000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'coggrow-fresh-'));
  const preload='data:text/javascript,'+encodeURIComponent('('+mockModel.toString()+')()');
  const server=spawn(process.execPath,['--import',preload,'server.js'],{
    cwd:new URL('..',import.meta.url),
    env:{...process.env,AI_BASE_URL:'https://mock.example/v1',AI_MODEL:'mock-text',AI_KEY:'mock',
      DATA_DIR:dir,PORT:'0',TZ:'Asia/Shanghai',SETUP_CODE:'test-only'}
  });
  t.after(async()=>{
    if(server.exitCode===null){const stopped=once(server,'exit');server.kill();await stopped;}
    await rm(dir,{recursive:true,force:true});
  });
  const [hello]=await once(server.stdout,'data');
  const origin='http://127.0.0.1:'+hello.toString().match(/on (\d+)/)[1]+'/api';
  let cookie='';
  async function api(path,body,status=200){
    const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{
      Cookie:cookie,'Content-Type':'application/json'
    },body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.has('set-cookie')) cookie=response.headers.get('set-cookie').split(';')[0];
    const data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data));
    return data;
  }

  await api('/setup',{username:'family',password:'test-password',setupCode:'test-only'});
  const [year,month,day]=dayKey('Asia/Shanghai').split('-').map(Number);
  const birthday=age=>String(year-age).padStart(4,'0')+'-'+String(month).padStart(2,'0')+'-'+String(Math.min(day,28)).padStart(2,'0');
  const accounts=[];
  for(const [age,band,grade] of [[8,'8～9 岁',3],[10,'10～12 岁',5],[14,'13～15 岁',8],[18,'16～18 岁',12]]){
    const {id}=await api('/children',{name:'试用'+age,birth:birthday(age),grade},201);
    accounts.push([id,band]);
  }
  const date=new Date(Date.UTC(year,month-1-227,Math.min(day,28))).toISOString().slice(0,10);
  const boundary=await api('/children',{name:'成年边界',birth:date,grade:12},201);
  assert.equal((await api('/child/'+boundary.id)).profile.ageMonths,227);
  await api('/children',{name:'越界',birth:birthday(19),grade:12},400);
  async function prepare(path){
    for(let attempt=0;attempt<50;attempt++){
      const found=await api(path+'/prepare',{background:true});
      assert.equal(found.readingIssue,undefined);
      if(found.question) return found;
      await setTimeout(12);
    }
    assert.fail('Question did not become available');
  }
  const limited=await api('/children',{name:'限流测试',birth:birthday(16),grade:11},201);
  const limitedPath='/child/'+limited.id;
  const denied=await api(limitedPath+'/start',{module:'cause'});
  const unavailable=await api(limitedPath+'/sessions/'+denied.id+'/prepare',{},503);
  assert.match(unavailable.error,/HTTP 429/);
  assert.equal((await api(limitedPath+'/sessions/'+denied.id)).question,undefined);
  const advanced='/child/'+accounts.at(-1)[0];
  const initialGame=await api(advanced+'/start',{module:'search'});
  assert.equal(initialGame.level,4);
  let game=initialGame;
  for(let step=0;step<3;step++){
    assert.equal(game.question.probe,true);
    const target=[...game.question.prompt][0];
    const answer=game.question.stimulus.split('\n').findIndex(row=>row.includes(target))+1;
    game=await api(advanced+'/sessions/'+game.id+'/answer',{index:game.index,answer,nonce:randomUUID()});
  }
  assert.equal(game.level,6);
  assert.equal(game.question.probe,undefined);
  const math=await api(advanced+'/start',{module:'math'});
  const mathPath=advanced+'/sessions/'+math.id;
  const wrong=math.question.options.find(option=>option.includes('甲')&&option.indexOf('甲')<option.indexOf('乙'));
  const right=math.question.options.find(option=>option.includes('乙')&&option.indexOf('乙')<option.indexOf('甲'));
  const afterWrong=await api(mathPath+'/answer',{index:0,answer:wrong,nonce:randomUUID()});
  assert.equal(afterWrong.last.error,'比较对象读反');
  const correction={index:0,answer:right,nonce:randomUUID()};
  assert.equal((await api(mathPath+'/retry-answer',correction)).correct,true);
  assert.equal((await api(mathPath+'/retry-answer',correction)).correct,true);
  const corrected=await api(advanced+'/export.json');
  assert.equal(corrected.trials.find(row=>row.session===math.id).info.correct,false);
  assert.equal(corrected.retries.length,1);
  await api(mathPath+'/stop',{});
  await api(advanced+'/sessions/'+game.id+'/stop',{});
  for(const [id,band] of accounts){
    const path='/child/'+id;
    assert.equal((await api(path)).profile.ageBand,band);
    const seen=new Set();
    for(let group=0;group<8;group++){
      const mode=group===7?'check':'train';
      const module=group===0?'reading':['reading','cause','sentence'][group%3];
      const result=await api(path+'/start',{module,mode,scheduled:group===0});
      const session=path+'/sessions/'+result.id;
      const [first,other]=await Promise.all([prepare(session),prepare(session)]);
      assert.deepEqual(first.question,other.question);
      assert.equal(first.question.correct,undefined);
      assert.equal(first.question.hint===undefined,mode==='check');
      let current=first;
      for(let slot=0;slot<4;slot++){
        const passage=current.question.passage;
        assert.ok(passage.startsWith(band));
        assert.ok(!seen.has(passage));
        seen.add(passage);
        assert.equal((await api(session)).question.passage,passage);
        const response={answer:'甲组',nonce:randomUUID(),index:slot};
        const [answered,duplicate]=await Promise.all([api(session+'/answer',response),api(session+'/answer',response)]);
        assert.equal(answered.index,slot+1);
        assert.equal(duplicate.index,slot+1);
        if(slot<3) current=await prepare(session);
        else assert.equal(answered.status,'complete');
      }
    }
    assert.equal(seen.size,32);
    const inspected=await api(path+'/drafts');
    const item=inspected.generated[0];
    await api(path+'/review',{id:item.id,withdraw:true});
    assert.ok((await api(path+'/drafts')).generated.find(q=>q.id===item.id).withdrawn);
    const exported=await api(path+'/export.json');
    assert.equal(exported.trials.filter(row=>exported.reading.some(item=>item.session===row.session)).length,32);
    assert.equal(exported.reading.length,32);
    const group=exported.reading.find(q=>q.id===item.id);
    assert.equal((await api(path+'/report')).sessions.find(q=>q.id===group.session).n,3);
  }
});
