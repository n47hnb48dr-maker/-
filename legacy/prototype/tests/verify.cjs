const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');const elements=new Map;const element=id=>{if(!elements.has(id))elements.set(id,{style:{},clientWidth:750,clientHeight:650,showModal(){this.open=true},close(){this.open=false}});return elements.get(id)};const ctx=vm.createContext({document:{getElementById:element},localStorage:{davylenLang:'ru',setItem(k,v){this[k]=v}},setTimeout(){},window:{addEventListener(){}},Intl,console,FormData:class{constructor(f){return Object.entries(f.values)}}});vm.runInContext(fs.readFileSync('i18n.js','utf8'),ctx);vm.runInContext(fs.readFileSync('app.js','utf8'),ctx);vm.runInContext(fs.readFileSync('booking.js','utf8'),ctx);vm.runInContext(fs.readFileSync('profiles.js','utf8'),ctx);const run=s=>vm.runInContext(s,ctx);run("details(1);switchRole('a');sendOffer({price:{value:'2000'}});switchRole('co');chooseTeam('a');confirmOrder()");assert.equal(run('jby(1).stage'),'selected');run("switchRole('a');confirmOrder()");assert.equal(run('stat(jby(1))'),1);run("nav('calendar')");assert.ok(element('orderlist').innerHTML.includes('Утрехт'));run("advance('work');jby(1).result=['assets/p0.jpg'];advance('review');switchRole('co');sendRevision({reason:{value:'Второй слой'}});switchRole('a');advance('review');switchRole('co');advance('accepted');advance('done');advance('done')");assert.equal(run('jby(1).commission'),200);assert.equal(run('jby(1).payout'),1800);assert.equal(run("db.jobs.filter(j=>j.paid).length"),1);run("nav('map');details(1);ownerPage();admin=true;ownerPage()");assert.ok(element('sheet').innerHTML.includes('1 800'));console.log('Offer, two confirmations, calendar, rework, payment and commission verified.')

run("reviewForm(1);submitReview({score:{value:'4'},comment:{value:'Ровный цвет стен'}});submitReview({score:{value:'5'},comment:{value:'Повтор'}})");
assert.equal(run("db.reviews.filter(r=>r.job===1&&r.from==='co').length"),1);assert.equal(run("scoreText('a')"),'4,5');
run("switchRole('a');reviewForm(1);submitReview({score:{value:'3'},comment:{value:'Три звезды'}})");
assert.equal(run("scoreText('co')"),'3,0');
run("switchRole('co');registration(); nextEnrollment({values:{trade:'Atelier Test',kvk:'01234567',structure:'BV',founded:'2020-01-01'}},0);nextEnrollment({values:{town:'Delft',person:'Test Person',email:'test@example.test',street:'Secret 111',phone:'0600000000',postcode:'1234 AB'}},1);nextEnrollment({values:{pref:'И то и другое',hub:'Утрехт',since:'2017',size:'2',specialty:'Фасады'}},2)");
assert.equal(run("actor()"),'me');assert.equal(run("db.cv.me.length"),0);assert.equal(run("displayName('me')"),'Atelier Test');
run("saveCV({end:{value:'2024-12'},start:{value:'2023-01'},values:{start:'2023-01',end:'2024-12',work:'Покраска',company:'Partner'}});switchRole('co');profile('me')");
assert.ok(element('sheet').innerHTML.includes('Partner'));assert.ok(!element('sheet').innerHTML.includes('Secret 111'));assert.ok(!element('sheet').innerHTML.includes('01234567'));
run("changeMode('teams');accounts();switchRole('me');registration()");assert.ok(element('sheet').innerHTML.includes('01234567'));
console.log('Registration, CV, profile privacy, bilateral reviews and duplicate prevention verified.')
run("db.jobs=[];teams.find(t=>t.id==='a').n=4;for(let i=1;i<=3;i++)db.jobs.push({...defaults().jobs[0],id:i,n:i===3?1:2});");
for(const id of [1,2]){
run("selected="+id+";switchRole('a');sendOffer({price:{value:'2000'}});switchRole('co');chooseTeam('a');confirmOrder();switchRole('a');confirmOrder()");
assert.equal(run("jby("+id+").stage"),"booked");
}
assert.equal(run("availability('a','2027-05-14','2027-05-15').free"),0);
run("selected=3;sendOffer({price:{value:'1000'}})");
assert.equal(run("jby(3).offers.some(o=>o.team==='a')"),false);
run("selected=2;switchRole('b');cancelBooking({reason:{value:'test'}})");
assert.equal(run("jby(2).stage"),"booked");
run("switchRole('a');cancelBooking({reason:{value:'Изменились даты'}})");
assert.equal(run("jby(2).stage"),"open");assert.equal(run("availability('a','2027-05-12','2027-05-14').free"),2);
assert.ok(run("bookingHistory(jby(2)).includes('Изменились даты')"));run("switchRole('b')");assert.equal(run("bookingHistory(jby(2))"),'');
run("switchRole('co')");assert.ok(run("bookingHistory(jby(2)).includes('Изменились даты')"));
console.log('Overlapping partial crews, capacity limit, cancellation rights, released places and history verified.');
