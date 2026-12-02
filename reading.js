import { createHash, randomUUID } from 'node:crypto';
import { AiGenerationError, AiQualityError, aiConfigured, generateReading, readingSpec, verifyReading } from './ai.js';
import { ageInMonths } from './rules.js';

export const readingModules=new Set(['reading','sentence','cause']);
export const readingCount=4;
const maxDailyCandidates=40;
const maxConcurrent=3;
const norm=text=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');

function pairs(text) {
  const normalized=[...norm(text)];
  return new Set(normalized.slice(1).map((char,i)=>normalized[i]+char));
}
function likeness(a,b) {
  const left=pairs(a), right=pairs(b);
  if(!left.size||!right.size) return 0;
  return 2*[...left].filter(pair=>right.has(pair)).length/(left.size+right.size);
}
export function overlaps(a,b) {
  if(!b.passage) return false;
  if(norm(a.passage)===norm(b.passage)) return true;
  if(likeness(a.passage,b.passage)>=.72) return true;
  return Boolean(a.scenario&&b.scenario&&(norm(a.scenario)===norm(b.scenario)||
    likeness(a.scenario,b.scenario)>=.78&&likeness(a.passage,b.passage)>=.45));
}
const fingerprint=passage=>createHash('sha256').update(norm(passage)).digest('hex');

export function readingBank({all,get,run,tx,today}) {
  const jobs=new Map();
  const pendingByChild=new Map();
  const shortError=message=>new AiGenerationError(message);

  function specFor(profile,session,edition) {
    return readingSpec({...profile,ageMonths:ageInMonths(profile.birth,session.date)},session.module,
      session.level,session.mode,edition);
  }

  function groupFor(child,session,spec) {
    return [child,session.module,session.mode,spec.band,spec.grade,spec.tier];
  }

  function reserve(group) {
    return get(`SELECT id,body FROM reading_items WHERE child=? AND module=? AND mode=? AND band=? AND grade=?
      AND tier=? AND session IS NULL AND withdrawn IS NULL ORDER BY created LIMIT 1`,...group);
  }

  function fill(child,session,profile,index) {
    const key=session.id+':'+index;
    const same=jobs.get(key);
    if(same) return same;
    if(pendingByChild.has(child)||jobs.size>=maxConcurrent) {
      return Promise.reject(shortError('出题服务正忙，请稍后重试。'));
    }
    const job=(async()=>{
      if(!aiConfigured()) throw shortError('未配置 AI 出题服务，请到家长设置查看。');
      for(let attempt=0;attempt<2;attempt++){
        const edition=tx(()=>{
          const date=today();
          const day=get('SELECT used FROM reading_budget WHERE child=? AND date=?',child,date);
          if((day?.used||0)>=maxDailyCandidates) throw shortError('今天的新题生成额度已用完。');
          run(`INSERT INTO reading_budget VALUES(?,?,1) ON CONFLICT(child,date) DO UPDATE SET used=used+1`,child,date);
          return get('SELECT count(*) AS n FROM reading_items WHERE child=?',child).n+(day?.used||0)+attempt;
        });
        const spec=specFor(profile,session,edition);
        const group=groupFor(child,session,spec);
        if(reserve(group)) return;
        const recent=all('SELECT body FROM reading_items WHERE child=? ORDER BY created DESC LIMIT 12',child)
          .map(row=>JSON.parse(row.body).scenario).filter(Boolean);
        try{
          const question=await generateReading(profile,session.module,{spec,recent});
          if(!isNew(child,question)) continue;
          const approved=await verifyReading(question,spec);
          if(!get('SELECT 1 FROM children WHERE id=?',child)) throw shortError('练习档案已关闭。');
          const created=run(`INSERT OR IGNORE INTO reading_items
            (id,child,module,mode,band,grade,tier,fingerprint,body,created) VALUES(?,?,?,?,?,?,?,?,?,?)`,
            randomUUID(),...group,fingerprint(approved.passage),JSON.stringify({...approved,readingVersion:1,model:process.env.AI_MODEL.trim()}),Date.now());
          if(created.changes) return;
        }catch(error){
          if(!(error instanceof AiQualityError)||attempt===1) throw error;
        }
      }
      throw shortError('模型返回了与已见材料相近的题目，请重试。');
    })().finally(()=>{
      jobs.delete(key);
      pendingByChild.delete(child);
    });
    jobs.set(key,job);
    pendingByChild.set(child,key);
    return job;
  }

  function isNew(child,question) {
    if(get('SELECT 1 FROM reading_items WHERE child=? AND fingerprint=?',child,fingerprint(question.passage))) return false;
    const past=all('SELECT body FROM reading_items WHERE child=?',child).map(row=>JSON.parse(row.body));
    if(past.some(old=>overlaps(question,old))) return false;
    const legacy=all("SELECT questions FROM sessions WHERE child=? AND rules_version='1' AND module IN ('reading','sentence','cause')",child);
    return !legacy.some(row=>JSON.parse(row.questions).some(old=>old&&overlaps(question,old)));
  }

  function claim(child,session,profile,index) {
    return tx(()=>{
      const current=get('SELECT questions,status FROM sessions WHERE id=? AND child=?',session.id,child);
      if(current?.status!=='active') return false;
      const questions=JSON.parse(current.questions);
      if(index>=questions.length||questions[index]) return true;
      const answered=get('SELECT count(*) AS n FROM trials WHERE session=?',session.id).n;
      if(index!==answered) return false;
      const item=reserve(groupFor(child,session,specFor(profile,session,0)));
      if(!item) return false;
      questions[index]=JSON.parse(item.body);
      run('UPDATE reading_items SET session=?,slot=? WHERE id=?',session.id,index,item.id);
      run('UPDATE sessions SET questions=? WHERE id=?',JSON.stringify(questions),session.id);
      return true;
    });
  }

  async function prepare(profile,session,index) {
    const child=session.child;
    if(!claim(child,session,profile,index)){
      await fill(child,session,profile,index);
      claim(child,session,profile,index);
    }
    if(index+1<readingCount&&aiConfigured()&&!reserve(groupFor(child,session,specFor(profile,session,0)))) {
      // The spare remains in the bank until the learner advances.
      void fill(child,session,profile,index+1).catch(()=>{});
    }
  }

  return {prepare};
}
