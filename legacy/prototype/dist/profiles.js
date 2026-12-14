'use strict';

const selfId = 'me';
const preferences = ['Ищу работу', 'Нанимаю маляров', 'И то и другое'];
const legalForms = ['Eenmanszaak', 'BV', 'VOF', 'Maatschap', 'CV', 'NV', 'Coöperatie', 'Stichting', 'Другая форма'];
const currentYear = new Date().getFullYear();
let enrollment, profileId, reviewOrder;

function initializeProfiles() {
  db.companies ||= {};
  db.gallery ||= {a:['assets/p2.jpg','assets/p4.jpg'], b:['assets/p1.jpg','assets/p5.jpg'], co:['assets/p0.jpg','assets/p3.jpg'], ext:['assets/p1.jpg']};
  db.cv.co ||= [];
  db.cv.ext ||= [];
  if (!db.reviews) {
    db.reviews = [];
    for (const [id, score, comment] of [[5,5,'Аккуратные стыки, ровный цвет. Сдали квартиру в согласованный день.'],[12,4,'Отделка получилась качественной. По ходу работ хотелось чаще получать фотографии.']]) {
      const job = jby(id);
      if (job?.stage === 'done') db.reviews.push({job:id, from:job.owner, to:job.team, score, comment, date:job.end});
    }
  }
  if (db.companies.me) syncMember();
}
function displayName(id) {
  return db.companies[id]?.trade || (id==='co'?db.name:id==='ext'?'Bouw & Co':teams.find(t=>t.id===id)?.name || T('Участник'));
}
function actorLabel(id) {
  if(id===selfId)return ({'Нанимаю маляров':T('Заказчик'),'Ищу работу':T('Исполнитель'),'И то и другое':T('Компания и бригада')})[db.companies.me.pref];
  return id==='co'?T('Компания'):T('Бригада');
}
function syncMember() {
  const c=db.companies.me;
  const member={id:selfId,name:c.trade,city:c.hub,region:[c.hub],n:Number(c.size),spec:c.specialty,pic:6};
  const idx=teams.findIndex(t=>t.id===selfId);
  if(idx<0) teams.push(member); else teams[idx]=member;
}
function canBid() {
  return actor()===selfId?db.companies.me.pref!==preferences[1]:!isCo()||db.pref==='И то и другое';
}
function registration() {
  const existing=db.companies.me;
  if(existing && actor()!==selfId) {switchRole(selfId);myProfile();return}
  enrollment=existing?{...existing}:{trade:'',legal:'',structure:legalForms[0],kvk:'',btw:'',founded:'',street:'',postcode:'',town:'',person:'',email:'',phone:'',pref:preferences[2],hub:'Утрехт',specialty:'Интерьеры',size:1,since:'',bio:''};
  enrollmentStep(0);
}
function enrollmentStep(step) {
  const c=enrollment;
  const text=(name,label,extra='required',type='text')=>fld(label,name,c[name],type,extra);
  const intro='<div class="stepbar" aria-hidden="true">'+[0,1,2].map(i=>'<i class="'+(i<=step?'done':'')+'"></i>').join('')+('</div><p class="stepnum">'+T('Шаг')+' ')+(step+1)+(' '+T('из 3 ·')+' ')+[T('Компания'),T('Адрес и контакты'),T('Профессиональный профиль')][step]+'</p>';
  let content='';
  if(step===0) content=text('trade',T('Торговое название'),'required maxlength="80" autocomplete="organization"')+text('legal',T('Юридическое наименование'),('maxlength="110" placeholder="'+T('Если отличается от торгового')+'"'))+sel(T('Правовая форма'),'structure',legalForms,c.structure)+'<div class="grid">'+text('kvk',T('Номер KVK'),('required inputmode="numeric" pattern="[0-9]{8}" maxlength="8" placeholder="'+T('8 цифр')+'" title="'+T('8 цифр')+'"'))+text('founded',T('Дата основания'),'required max="'+new Date().toISOString().slice(0,10)+'"','date')+'</div>'+text('btw',T('BTW-id · при наличии'),('pattern="NL[0-9]{9}B[0-9]{2}" maxlength="14" placeholder="NL123456789B01" title="'+T('NL, 9 цифр, B и 2 цифры')+'"'));
  if(step===1) content=text('street',T('Улица и номер дома'),'required maxlength="120" autocomplete="street-address"')+'<div class="grid">'+text('postcode',T('Почтовый индекс'),'required pattern="[1-9][0-9]{3} ?[A-Za-z]{2}" placeholder="1234 AB" autocomplete="postal-code"')+text('town',T('Населённый пункт'),'required autocomplete="address-level2" maxlength="70"')+'</div>'+text('person',T('Контактное лицо'),'required autocomplete="name" maxlength="80"')+text('email',T('Рабочая почта'),'required autocomplete="email" maxlength="120"','email')+text('phone',T('Телефон'),'required autocomplete="tel" maxlength="26" minlength="7"','tel')+('<small>'+T('Улица, индекс, контакты и налоговый номер доступны в настройках вашего аккаунта.')+'</small>');
  if(step===2) content=sel(T('Как будете работать'),'pref',preferences,c.pref)+sel(T('Основной регион выезда'),'hub',Object.keys(cities),c.hub)+sel(T('Специализация'),'specialty',SPECS,c.specialty)+'<div class="grid">'+text('size',T('Человек в бригаде'),'required min="1" max="999"','number')+text('since',T('В профессии с'),'min="1900" max="'+currentYear+('" placeholder="'+T('Год')+'"'),'number')+('</div><label>'+T('О себе или компании')+'<textarea name="bio" maxlength="900" placeholder="'+T('Какие работы выполняете?')+'">')+esc(c.bio)+'</textarea></label>';
  const back=step?'<button type="button" class="btn" onclick="backEnrollment(this.form,'+step+')">'+T('Назад')+'</button>':'';
  modal(step===0?T('Регистрация компании'):step===1?T('Адрес и контакты'):T('Ваш профиль'), intro+'<form class="stack" onsubmit="event.preventDefault();nextEnrollment(this,'+step+')">'+content+'<div class="actions">'+back+'<button class="btn primary">'+(step===2?T('Сохранить профиль'):T('Продолжить'))+'</button></div></form>');
}
function backEnrollment(f,step) {Object.assign(enrollment,Object.fromEntries(new FormData(f)));enrollmentStep(step-1)}
function nextEnrollment(f,step) {
  const fields=Object.fromEntries(new FormData(f));
  Object.keys(fields).forEach(k=>fields[k]=String(fields[k]).trim());
  Object.assign(enrollment,fields);
  if(step<2){enrollmentStep(step+1);return}
  if(Number(enrollment.size)<peakBooked(selfId,'0001-01-01','9999-12-31')){f.size.setCustomValidity(T('Размер бригады меньше числа маляров в действующих бронях'));f.size.reportValidity();f.size.oninput=()=>f.size.setCustomValidity('');return}
  if(db.companies.me && ['trade','legal','structure','kvk','founded','street','postcode','town'].some(k=>db.companies.me[k]!==enrollment[k]))delete db.reg.me;
  db.companies.me={...enrollment,postcode:enrollment.postcode.toUpperCase()};
  db.gallery.me ||= [];db.cv.me ||= [];db.activeTeam=activeTeam=selfId;db.role='team';db.registered=true;
  syncMember();save();render();profile(selfId);toast(T('Профиль сохранён'));
}

function myProfile(){profile(actor())}
function ratings(id){return db.reviews.filter(r=>r.to===id)}
function scoreText(id) {
  const rs=ratings(id);
  return rs.length?(rs.reduce((a,r)=>a+r.score,0)/rs.length).toLocaleString(LOC,{minimumFractionDigits:1,maximumFractionDigits:1}):'';
}
function teamCard(t) {
  const score=scoreText(t.id),images=db.gallery[t.id]||[];
  return '<button class="card" onclick="profile(\''+t.id+'\')">'+(images.length?'<div class="cover"><img src="'+esc(images[0])+'" alt="'+T('Работа из портфолио')+'"></div>':'')+'<div class="cardbody"><div class="row"><img class="avatar" src="assets/p'+t.pic+'.jpg" alt=""><div><h3>'+esc(displayName(t.id))+'</h3><small>'+esc(T(t.city))+' · '+t.n+(' '+T('чел.')+'</small></div></div><div class="cardfoot">')+esc(T(t.spec))+'<span class="rating">'+(score?'★ '+score:T('Пока без оценок'))+'</span></div></div></button>';
}
function experienceText(id) {
  const year=db.companies[id]?.since || ({a:2018,b:2014,co:2016,ext:2017})[id];
  if(!year)return '';
  const years=Math.max(0,currentYear-year);
  return years?TP('{n} лет опыта',years):T('В профессии с {year} года',{year});
}
function cvPeriod(c) {
  if(!c.start)return c.dates||'';
  const format=m=>new Date(m+'-15T12:00').toLocaleDateString(LOC,{year:'numeric',month:'short'});
  return format(c.start)+' — '+(c.end?format(c.end):T('по настоящее время'));
}
function section(title,action=''){return '<div class="sectionhead"><h3>'+title+'</h3>'+action+'</div>'}
function soft(label,call){return '<button class="softbtn" onclick="'+call+'">'+label+'</button>'}
function profile(id) {
  profileId=id;
  const t=teams.find(t=>t.id===id),c=db.companies[id],mine=actor()===id,cv=db.cv[id]||[],gallery=db.gallery[id]||[],rs=ratings(id),score=scoreText(id);
  const city=c?.town||t?.city||'Утрехт',jobs=db.jobs.filter(j=>j.team===id&&[1,2].includes(stat(j)));
  let body='<div class="profile-banner"><div class="panelphoto"></div><div class="profile-info"><img class="avatar" src="assets/p'+(t?.pic||7)+'.jpg" alt=""><h3>'+esc(displayName(id))+'</h3><p>'+esc(T(city))+' · '+esc(T(c?.specialty||t?.spec||'Малярная компания'))+'</p><p class="rating">'+(score?'★ '+score+' · ':'')+esc(experienceText(id))+'</p></div></div>';
  if(c?.bio)body+='<p>'+esc(c.bio)+'</p>';
  if(c){body+=row(T('Компания'),esc(c.legal||c.trade)+' · '+esc(c.structure))+(mine?row('KVK',esc(c.kvk)):'')+row(T('Дата основания'),dmy(c.founded)+' '+c.founded.slice(0,4))}
  if(t)body+=row(T('Регион выезда'),t.region.map(r=>esc(T(r))).join(', '))+row(T('Размер бригады'),t.n+(' '+T('чел.')))+row(T('Доступность'),jobs.length?jobs.map(j=>dates(j)+(' '+T('· свободно')+' ')+availability(id,j.start,j.end).free+(' '+T('из')+' ')+t.n).join('; '):T('Свободны для бронирования'));
  body+=verifyBox(id);
  if(mine&&c)body+=soft(T('Редактировать данные компании'),'registration()');
  body+=section(T('Фотографии работ'),mine?soft(T('Добавить фото'),'uploadGallery()'):'');
  body+=gallery.length?'<div class="gallery">'+gallery.map((src,i)=>('<button aria-label="'+T('Открыть фото')+' ')+(i+1)+'" onclick="galleryPhoto('+i+')"><img src="'+esc(src)+('" alt="'+T('Фото работы')+' ')+(i+1)+'"></button>').join('')+'</div>':('<small>'+T('Фотографий пока нет.')+'</small>');
  body+=section(T('Опыт работы · CV'),mine?soft(T('Добавить проект'),'addCV()'):'');
  body+=cv.length?cv.map((v,i)=>'<div class="cvrow"><strong>'+esc(v.company)+'</strong><p class="projectDate"><small>'+esc(cvPeriod(v))+'</small></p><p>'+esc(T(v.work))+'</p>'+(v.status==='ok'?('<span class="verified">'+T('✓ Сотрудничество подтверждено')+'</span>'):v.status==='wait'?('<small>'+T('Фактура на проверке')+'</small>'):mine?soft(T('Подтвердить сотрудничество'),'checkForm(\'cv\',\''+id+'\','+i+')'):'')+'</div>').join(''):('<small>'+T('Проекты ещё не добавлены.')+'</small>');
  body+=section((T('Отзывы ·')+' ')+rs.length,score?'<span class="rating">★ '+score+' / 5</span>':'');
  const eligible=db.jobs.filter(j=>reviewTarget(j)===id&&!hasReview(j));
  if(eligible.length)body+=soft(T('Оставить отзыв'),'pickReview()');
  body+=rs.length?rs.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(r=>'<div class="box scoreCard"><div class="reviewline"><strong>'+esc(displayName(r.from))+'</strong><span class="stars" aria-label="'+r.score+(' '+T('из 5')+'">')+('★'.repeat(r.score))+('☆'.repeat(5-r.score))+'</span></div><p class="reviewcomment">'+esc(T(r.comment))+'</p><small>'+esc(T(jby(r.job)?.title||'Завершённый заказ'))+' · '+esc(r.date.split('-').reverse().join('.'))+'</small></div>').join(''):('<p class="muted">'+T('После завершения заказа здесь появятся оценки партнёров.')+'</p>');
  if(jby(selected))body+='<div class="actions">'+btn(T('К объекту'),'details('+selected+')')+'</div>';
  modal(T('Профиль'),body);
}
function galleryPhoto(i){const id=profileId,src=db.gallery[id]?.[i];if(src)modal(T('Фотография работы'),'<img style="max-width:100%;display:block;margin:auto" src="'+esc(src)+'"><div class="actions">'+btn(T('К профилю'),'profile(\''+id+'\')')+'</div>')}
function uploadGallery(){if(actor()!==profileId)return;modal(T('Добавить фотографии'),form(files(T('До четырёх фотографий за раз'),'photos','multiple required'),'saveGallery',T('Добавить в портфолио')))}
async function saveGallery(f) {
  const id=profileId;if(id!==actor())return;
  if(f.photos.files.length>4){toast(T('Выберите до четырёх фотографий'));return}
  const current=db.gallery[id]||[];
  try{
    const photos=await pictures(f.photos);
    db.gallery[id]=[...current,...photos];
    try {save()}catch(e){db.gallery[id]=current;throw e}
    profile(id);
  }catch{modal(T('Фотографии не сохранены'),('<p>'+T('Попробуйте добавить по одному изображению в формате JPEG или PNG. Возможно, память браузера заполнена.')+'</p>')+btn(T('К профилю'),'profile(\''+id+'\')'))}
}
function addCV(){if(actor()!==profileId)return;modal(T('Проект в CV'),form(fld(T('Компания-партнёр'),'company','','text','required maxlength="90"')+'<div class="grid">'+fld(T('Начало'),'start','','month','required')+fld(T('Окончание'),'end','','month')+('</div><small>'+T('Для текущего проекта оставьте окончание пустым.')+'</small><label>'+T('Что вы выполняли')+'<textarea required name="work" maxlength="1000"></textarea></label>'),'saveCV',T('Сохранить проект')))}
function saveCV(f){if(actor()!==profileId)return;if(f.end.value&&f.end.value<f.start.value){f.end.setCustomValidity(T('Проверьте период проекта'));f.end.reportValidity();f.end.oninput=()=>f.end.setCustomValidity('');return}db.cv[actor()].push({...Object.fromEntries(new FormData(f)),status:'new'});save();profile(actor())}

function reviewTarget(j){if(j.stage!=='done'||j.owner===j.team)return null;return own(j)?j.team:chosen(j)?j.owner:null}
function hasReview(j){return db.reviews.some(r=>r.job===j.id&&r.from===actor())}
function reviewActions(j){const to=reviewTarget(j);if(!to)return '';return '<div class="actions">'+(hasReview(j)?'':btn(T('Оставить отзыв'),'reviewForm('+j.id+')','primary'))+btn(T('Профиль партнёра'),'profile(\''+to+'\')')+'</div>'}
function pickReview(){const jobs=db.jobs.filter(j=>reviewTarget(j)===profileId&&!hasReview(j));if(jobs.length===1){reviewForm(jobs[0].id);return}modal(T('Выберите завершённый заказ'),'<div class="stack">'+jobs.map(j=>btn(esc(j.title)+' · '+dates(j),'reviewForm('+j.id+')')).join('')+'</div>')}
function reviewForm(id) {
  const j=jby(id),to=j&&reviewTarget(j);
  if(!to||hasReview(j))return;
  reviewOrder=id;
  const stars=('<fieldset class="starfield"><legend>'+T('Оценка от 1 до 5')+'</legend><div class="stars-input">')+[1,2,3,4,5].map(n=>'<label><input required type="radio" name="score" value="'+n+'" aria-label="'+n+(' '+T('из 5')+'" onchange="paintStars(this)"><span aria-hidden="true">★</span></label>')).join('')+'</div></fieldset>';
  modal(T('Оставить отзыв'),'<p><strong>'+esc(displayName(to))+'</strong><br><small>'+esc(j.title)+'</small></p>'+form(stars+('<label>'+T('Комментарий')+'<textarea name="comment" required maxlength="1200" placeholder="'+T('Что стоит знать о работе с этим партнёром?')+'"></textarea></label>'),'submitReview',T('Опубликовать отзыв')));
}
function paintStars(input){input.closest('.stars-input').querySelectorAll('label').forEach((l,i)=>l.classList.toggle('lit',i<Number(input.value)))}
function submitReview(f) {
  const j=jby(reviewOrder),to=j&&reviewTarget(j),score=Number(f.score.value),comment=f.comment.value.trim();
  if(!to||hasReview(j)||!Number.isInteger(score)||score<1||score>5)return;
  if(!comment){f.comment.setCustomValidity(T('Введите комментарий'));f.comment.reportValidity();f.comment.oninput=()=>f.comment.setCustomValidity('');return}
  db.reviews.push({job:j.id,from:actor(),to,score,comment,date:new Date().toISOString().slice(0,10)});
  notice((T('Новый отзыв ·')+' ')+T(j.title),to);render();profile(to);toast(T('Отзыв опубликован'));
}
initializeProfiles();
render();
