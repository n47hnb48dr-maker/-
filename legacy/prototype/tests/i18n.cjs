// Прогоняет основной сценарий на каждом языке и проверяет, что русский текст не просачивается в интерфейс.
const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const langs=['nl','en','es','de','fr','ro','ru','uk','pl'];
for(const lang of langs){
  const elements=new Map;const element=id=>{if(!elements.has(id))elements.set(id,{style:{},innerHTML:'',clientWidth:750,clientHeight:650,showModal(){this.open=true},close(){this.open=false}});return elements.get(id)};
  const ctx=vm.createContext({document:{getElementById:element},localStorage:{davylenLang:lang,setItem(k,v){this[k]=v}},setTimeout(){},window:{addEventListener(){}},Intl,console,FormData:class{constructor(f){return Object.entries(f.values)}}});
  for(const f of ['i18n.js','app.js','booking.js','profiles.js'])vm.runInContext(fs.readFileSync(f,'utf8'),ctx);
  const run=s=>vm.runInContext(s,ctx),html=[];
  const grab=()=>html.push(element('head').innerHTML,element('app').innerHTML,element('sheet').innerHTML);
  run("render()");grab();run("changeMode('teams')");grab();run("changeMode('jobs');filters()");grab();
  run("details(1);switchRole('a');sendOffer({price:{value:'2000'}});switchRole('co');chooseTeam('a');confirmOrder();switchRole('a');confirmOrder()");grab();
  run("nav('calendar')");grab();run("nav('orders')");grab();
  run("advance('work');jby(1).result=['assets/p0.jpg'];advance('review');switchRole('co');advance('accepted');advance('done')");grab();
  run("nav('map');details(1)");grab();run("profile('a')");grab();run("profile('b')");grab();run("createJob()");grab();run("registration()");grab();run("enrollmentStep(1)");grab();run("enrollmentStep(2)");grab();run("accounts()");grab();run("langMenu()");grab();run("ownerGate()");grab();run("admin=true;ownerPage()");grab();run("notices()");grab();run("selected=1;cancelDialog()");grab();run("selected=2;details(2)");grab();
  assert.equal(run('jby(1).payout'),1800);
  const text=html.join(' ').replace(/<[^>]+>/g,' ').replace(/Русский|Українська/g,'');
  const cyr=text.match(/[А-Яа-яЁёІіЇїЄє][^<>]{0,40}/g)||[];
  if(lang==='ru'){console.log(lang,'ok');continue}
  if(lang==='uk'){const ru=text.match(/[^\s<>]*[ыэъёЫЭЪЁ][^\s<>]*/g)||[];assert.deepEqual(ru,[],'uk: Russian words '+JSON.stringify(ru.slice(0,8)));console.log(lang,'ok — no Russian words left');continue}
  assert.deepEqual(cyr,[],lang+': untranslated '+JSON.stringify(cyr.slice(0,8)));
  console.log(lang,'ok — no Russian text left');
}
