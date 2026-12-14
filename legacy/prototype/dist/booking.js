'use strict';

function peakBooked(teamId, start, end) {
  const changes = new Map();
  function add(day, delta) {
    changes.set(day, (changes.get(day) || 0) + delta);
  }
  for (const job of db.jobs) {
    if (job.team !== teamId || ![1, 2].includes(stat(job))) continue;
    const first = job.start > start ? job.start : start;
    const last = job.end < end ? job.end : end;
    if (first > last) continue;
    add(Date.parse(first), Number(job.n));
    add(Date.parse(last) + 86400000, -Number(job.n));
  }
  let occupied = 0, peak = 0;
  for (const day of [...changes.keys()].sort((a,b)=>a-b)) {
    occupied += changes.get(day);
    peak = Math.max(peak, occupied);
  }
  return peak;
}
function availability(id, start, end) {
  const total = teams.find(t=>t.id===id)?.n || 0;
  return {total, free:Math.max(0, total - peakBooked(id,start,end))};
}
function capacityPanel(id, job) {
  const {total,free} = availability(id,job.start,job.end);
  return ('<div class="capacity"><div class="reviewline"><strong>'+T('Бригада на эти даты')+'</strong><span>')+dates(job)+('</span></div><p>'+T('Свободно')+' '+'<b>')+free+(' '+T('из')+' ')+total+('</b> '+T('· на объект нужно')+' ')+job.n+('</p><meter aria-label="'+T('Свободные маляры')+'" min="0" max="')+Math.max(1,total)+'" value="'+free+'"></meter></div>';
}
function checkCapacity(id, job) {
  if (availability(id,job.start,job.end).free >= job.n) return true;
  modal(T('Недостаточно свободных маляров'),capacityPanel(id,job)+'<div class="actions">'+btn(T('Вернуться к объекту'),'details('+job.id+')')+'</div>');
  return false;
}
function cancelDialog() {
  const job=jby(selected);
  if(job.stage!=='booked'||(!own(job)&&!chosen(job)))return;
  modal(T('Отменить бронирование?'), '<p>'+esc(T(job.title))+' · '+dates(job)+('</p><p>'+T('Объект снова появится на карте со статусом «Ищут маляров». В календаре бригады освободятся места для')+' ')+job.n+(' '+T('чел.')+'</p>')+form(('<label>'+T('Причина отмены · по желанию')+'<textarea name="reason" maxlength="400"></textarea></label>'),'cancelBooking',T('Подтвердить отмену'))+'<div class="actions">'+btn(T('Сохранить бронь'),'details('+job.id+')')+'</div>');
}
function cancelBooking(form) {
  const job=jby(selected);
  if(job.stage!=='booked'||(!own(job)&&!chosen(job)))return;
  const partner=own(job)?job.team:job.owner;
  job.cancellations ||= [];
  job.cancellations.push({team:job.team,by:actor(),at:new Date().toISOString(),start:job.start,end:job.end,n:job.n,price:job.price,reason:form.reason.value.trim()});
  job.offers=job.offers.filter(o=>o.team!==job.team);
  Object.assign(job,{stage:'open',team:null,coOK:false,teamOK:false,price:job.listedPrice??job.price});
  delete job.fee;
  notice((T('Бронь отменена ·')+' ')+T(job.title),partner);
  render();details(job.id);
}
function bookingHistory(job) {
  const entries=(job.cancellations||[]).filter(c=>own(job)||c.team===actor());
  if(!entries.length)return '';
  return ('<details class="history"><summary>'+T('История бронирований ·')+' ')+entries.length+'</summary>'+entries.slice().reverse().map(c=>('<div class="cvrow"><strong>'+T('Бронь отменена')+'</strong><p>')+esc(displayName(c.by))+' · '+new Date(c.at).toLocaleDateString(LOC)+'</p><small>'+esc(displayName(c.team))+' · '+dates(c)+' · '+c.n+(' '+T('чел. ·')+' ')+money(c.price)+'</small>'+(c.reason?'<p>'+esc(c.reason)+'</p>':'')+'</div>').join('')+'</details>';
}
