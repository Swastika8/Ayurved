import {STORAGE_KEY,escapeHTML as h,currentWeek,indiaDate,SLOTS,timeLabel,dateLabel,slotAvailable,can,seedState,uid,softDelete,restoreEntry} from './demo-core.mjs';
import {matchSymptoms,hasUrgentTerms} from './symptoms.mjs';
import {freshLetterpad,snapshotPrescription,paintStroke,paintNote} from './letterpad-core.mjs';
const q=(s,r=document)=>r.querySelector(s), qa=(s,r=document)=>[...r.querySelectorAll(s)];
let state;
try {const saved=JSON.parse(localStorage.getItem(STORAGE_KEY));state=saved?.version===2?saved:seedState();} catch {state=seedState();}
if(!Array.isArray(state.prescriptions)){
  state.prescriptions=[];
  for(const [id,note] of Object.entries(state.notes||{})){
    const patient=state.patients.find(p=>p.id===id);
    if(patient&&(note.text?.trim()||note.strokes?.length))state.prescriptions.push(snapshotPrescription(note,patient,{hospital:state.hospital,address:state.address}));
  }
}
// Retire the old default booking link in existing browser-local previews too.
state.navigation=state.navigation.filter(n=>n.id!=='consultation');
const defaultNavIds=new Set(['home','about','treatments','faqs','reviews','photos','story','doctor','journal','contact']);
const prescriptionImages=new Map();
let padDraft=null,selectedCondition=null;
let role='patient',panel='records',selectedPatient=null,selectedVisit=null,search='',draft=null,otp=null,otpExpires=0,otpAttempts=0,confirmResolve=null,toastTimer;
const booking=q('#booking-dialog'), confirmDialog=q('#confirm-dialog'), receipt=q('#receipt-dialog');
const removed=(kind,id)=>state.removed.includes(`${kind}:${id}`);
function save(){try{localStorage.setItem(STORAGE_KEY,JSON.stringify(state));return true;}catch{notify('Browser storage is unavailable or full. Changes remain in this tab only.');return false;}}
function notify(message){q('#toast').textContent=message;q('#toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>q('#toast').hidden=true,4500);}
const icon=name=>`<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const btn=(action,label,extra='',cls='button secondary')=>`<button class="${cls}" data-action="${action}" ${extra}>${label}</button>`;
const formatStatus=s=>`<span class="status ${h(s)}">${h(s)}</span>`;
function modal(dialog){dialog.showModal();document.body.classList.add('dialog-open');}
qa('dialog').forEach(d=>d.addEventListener('close',()=>{if(!q('dialog[open]'))document.body.classList.remove('dialog-open');}));

function askDelete(label,description='This action will be recorded in the Admin deletion log.'){
  if(confirmDialog.open)return Promise.resolve(false);
  confirmDialog.innerHTML=`<div class="eyebrow">PLEASE CONFIRM</div><h2 id="confirm-title">${h(label)}</h2><p>${h(description)}</p><label for="delete-word">Type <strong>delete</strong> to continue</label><input id="delete-word" autocomplete="off" spellcheck="false" placeholder="delete"><div class="dialog-actions">${btn('keep','Keep it','','button secondary')}<button id="confirm-delete" class="button danger" disabled>Confirm</button></div>`;
  modal(confirmDialog);q('#delete-word').focus();
  return new Promise(resolve=>confirmResolve=resolve);
}
function finishConfirm(value){confirmDialog.close();const resolve=confirmResolve;confirmResolve=null;resolve?.(value);}
confirmDialog.addEventListener('cancel',event=>{event.preventDefault();finishConfirm(false);});
confirmDialog.addEventListener('close',()=>{if(confirmResolve){const resolve=confirmResolve;confirmResolve=null;resolve(false);}});
document.addEventListener('input',event=>{if(event.target.id==='delete-word')q('#confirm-delete').disabled=event.target.value!=='delete';});
confirmDialog.addEventListener('click',event=>{if(event.target.id==='confirm-delete' && q('#delete-word').value==='delete')finishConfirm(true);});

function renderNav(){
  const patientLinks=state.navigation.filter(n=>{if(n.id==='consultation')return false;const s=n.target;return state.visibility[`nav:${n.id}`]!==false&&!removed('section',s)&&state.visibility[s]!==false&&(!s.startsWith('card-')||state.cards.some(c=>c.id===s));});
  const nav=q('#main-nav'),mobile=matchMedia('(max-width:960px)').matches;
  const visible=role==='patient'?patientLinks:[{label:'Dashboard',target:'records'},{label:'Patients',target:'records'},{label:'Appointments',target:'appointments'},{label:'Letterpad',target:'letterpad'},{label:'Site controls',target:'site'},...(role==='admin'?[{label:'Content studio',target:'content'},{label:'Deletion log',target:'trash'}]:[]),{label:'View website',target:'website'}];
  const custom=n=>role==='patient'&&!defaultNavIds.has(n.id);
  const link=n=>role==='patient'?`<a href="#${h(n.target)}" data-nav-target="${h(n.target)}" ${custom(n)?'data-custom-nav':''}>${h(n.label)}</a>`:`<a href="#workspace" data-workspace-target="${h(n.target)}">${h(n.label)}</a>`;
  const hasCustom=visible.some(custom);
  nav.innerHTML=mobile?visible.map(link).join(''):`<div class="nav-primary">${visible.map(link).join('')}</div>${hasCustom?'<details class="nav-overflow"><summary>More <span aria-hidden="true">⌄</span></summary><div class="overflow-menu"></div></details>':''}`;
  if(!mobile&&hasCustom){
    const main=q('.nav-primary',nav),more=q('.nav-overflow',nav),overflow=q('.overflow-menu',nav);
    const gap=parseFloat(getComputedStyle(main).columnGap)||0;
    const width=()=>[...main.children].reduce((sum,el)=>sum+el.offsetWidth,0)+Math.max(0,main.children.length-1)*gap;
    const available=width()<=nav.clientWidth?nav.clientWidth:nav.clientWidth-more.offsetWidth-15;
    while(width()>available){const extras=qa('[data-custom-nav]',main);if(!extras.length)break;overflow.prepend(extras.at(-1));}
    more.hidden=!overflow.children.length;
  }
  const name=state.hospital;
  qa('.brand>span').forEach(el=>el.innerHTML=`${h(name.toUpperCase())}<small>AYURVEDIC HOSPITAL</small>`);
}
let resizePending=false;new ResizeObserver(()=>{if(!resizePending){resizePending=true;requestAnimationFrame(()=>{resizePending=false;renderNav();});}}).observe(q('#main-nav'));
document.addEventListener('click',event=>{
  const staffLink=event.target.closest('[data-workspace-target]');
  if(staffLink){event.preventDefault();if(staffLink.dataset.workspaceTarget==='website')setRole('patient');else{panel=staffLink.dataset.workspaceTarget;renderWorkspace();window.scrollTo({top:0,behavior:'instant'});}q('.nav-overflow')?.removeAttribute('open');return;}
  const link=event.target.closest('[data-nav-target]');if(!link)return;
  q('.nav-overflow')?.removeAttribute('open');
  const target=link.dataset.navTarget;
  if(target==='booking'){event.preventDefault();openBooking();}
  else if(role!=='patient'){event.preventDefault();setRole('patient');requestAnimationFrame(()=>document.getElementById(target)?.scrollIntoView({behavior:'smooth'}));}
});

function renderPublic(){
  state.sections.forEach(s=>{const el=document.getElementById(s.id);if(el)el.hidden=removed('section',s.id)||state.visibility[s.id]===false;});
  qa('.treatment-card').forEach((el,i)=>{el.dataset.contentKey=`treatment-${i}`;el.hidden=removed('content',`treatment-${i}`)||state.visibility[`content:treatment-${i}`]===false;});
  qa('#journal-grid>article').forEach((el,i)=>el.hidden=removed('content',`journal-${i}`)||state.visibility[`content:journal-${i}`]===false);
  qa('.faq-list>details').forEach((el,i)=>el.hidden=removed('content',`faq-${i}`)||state.visibility[`content:faq-${i}`]===false);
  qa('#public-page img').forEach(img=>{const id=img.getAttribute('src')?.match(/assets\/(.+)\.jpg/)?.[1];if(id)img.hidden=removed('photo',id);});
  q('#photo-gallery').innerHTML=state.photos.filter(p=>!removed('photo',p.id)).map(p=>`<button class="gallery-item" data-action="view-photo" data-id="${p.id}" aria-label="View ${h(p.title)}"><img src="${h(p.src)}" alt="${h(p.title)} · Placeholder photo" loading="lazy"><span>${h(p.title)} <i>↗</i></span></button>`).join('')||'<p class="empty-state">New photographs will appear here.</p>';
  q('#review-cards').innerHTML=state.reviews.map(r=>`<article class="review-card"><div class="stars" aria-label="Sample five-star review">★★★★★</div><blockquote>“${h(r.text)}”</blockquote><strong>${h(r.name)}</strong><small>Illustrative Google review · Not a real testimonial</small></article>`).join('')||'<p class="empty-state">Reviews will appear here.</p>';
  q('#address-card').innerHTML=`${icon('pin')}<div class="eyebrow">SAMPLE LOCATION</div><h3>${h(state.address.title)}</h3><p>${h(state.address.text)}</p><p>${h(state.address.hours)}</p><a class="text-link" href="https://maps.google.com/?q=Koregaon+Park+Pune" target="_blank" rel="noopener">Open sample map ↗</a>`;
  q('#custom-sections').innerHTML=state.cards.filter(c=>state.visibility[c.id]!==false).map(c=>`<article class="custom-card" id="${h(c.id)}"><div class="eyebrow">${h(c.category||'FROM SWASTHYAM')}</div><h3>${h(c.title)}</h3><p>${h(c.text)}</p></article>`).join('');
  if(role!=='patient')q('#site-footer').hidden=true;
  renderNav();
}

function setRole(next){
  if(!['patient','doctor','admin'].includes(next))return;
  role=next;panel='records';selectedPatient=null;selectedVisit=null;search='';q('#global-search').value='';q('#search-results').innerHTML='';
  qa('[data-role]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.role===role)));
  q('#public-page').hidden=role!=='patient';q('#workspace').hidden=role==='patient';window.scrollTo({top:0,behavior:'instant'});
  document.body.dataset.role=role;q('#site-footer').hidden=role!=='patient'||removed('section','site-footer')||state.visibility['site-footer']===false;renderNav();
  q('#global-search').placeholder=role==='patient'?'Search your symptoms':'Search patient name or patient ID';
  q('label[for="global-search"]').textContent=q('#global-search').placeholder;
  q('#search-caption').textContent=role==='patient'?'A little guidance for your next step':`${role==='admin'?'Admin':'Doctor'} workspace · Find a patient, continue their care`;
  if(role!=='patient')renderWorkspace();
}
qa('[data-role]').forEach(b=>b.addEventListener('click',()=>setRole(b.dataset.role)));
q('#global-search-form').addEventListener('submit',e=>{e.preventDefault();runSearch();});
q('#global-search').addEventListener('input',runSearch);
function runSearch(){
  const previous=search;search=q('#global-search').value.trim();
  if(role!=='patient'){selectedPatient=null;if(panel==='records')renderRecords();else{panel='records';renderWorkspace();}return;}
  if(previous!==search)selectedCondition=null;
  if(!search){q('#search-results').innerHTML='';return;}
  const matches=matchSymptoms(search),urgent=hasUrgentTerms(search);
  q('#search-results').innerHTML=`<div class="condition-results"><div class="condition-heading"><strong>Conditions associated with these symptoms</strong><small>Reference matches, not a diagnosis. This list is incomplete; a clinician must assess your symptoms.</small></div>${urgent?'<div class="urgent-notice" role="alert"><strong>Some symptoms need urgent assessment.</strong><p>If you have chest pain, severe breathing difficulty, sudden weakness, or a sudden severe headache, seek local emergency care now rather than waiting for a routine appointment.</p><a href="https://www.nhs.uk/symptoms/shortness-of-breath/" target="_blank" rel="noopener">Emergency guidance ↗</a></div>':''}<div class="condition-options">${matches.map(item=>`<article class="condition-option ${selectedCondition===item.id?'selected':''}"><button data-action="choose-condition" data-id="${item.id}" aria-pressed="${selectedCondition===item.id}"><span>${h(item.name)}</span><small>${item.symptoms.map(h).join(' · ')}</small><i>${selectedCondition===item.id?'Selected':'Discuss this option'} ↗</i></button><a href="${item.source}" target="_blank" rel="noopener">NHS reference ↗</a></article>`).join('')||'<p class="no-condition-match">No reference match found. You can still book a consultation with your symptoms included.</p>'}</div><div class="search-consultation"><p>${selectedCondition?'Your symptoms and selected discussion topic will be included.':'Your entered symptoms will be included in the booking form.'}</p>${btn('symptom-book','Book a consultation','','button primary')}</div></div>`;
}

function openBooking(interest,symptoms=''){
  if(q('#detail-dialog').open)q('#detail-dialog').close();
  if(booking.open)return;
  window.setMenu?.(false);
  draft={date:currentWeek().find(d=>!d.past)?.key,time:'',phone:'',name:'',symptoms,interest:interest||'Ayurvedic consultation',step:1};otp=null;
  renderBooking();modal(booking);
}
window.SwasthyamDemo={openBooking,isRemoved:removed,isHidden:(kind,id)=>state.visibility[`${kind}:${id}`]===false};
function bookingHead(){return `<button class="dialog-close" data-action="cancel-booking" aria-label="Close booking">×</button><div class="eyebrow">YOUR FIRST STEP TO FEELING WELL</div><h2 id="flow-title">A little time.<br><em>Just for you.</em></h2><div class="booking-steps">${['Time & mobile','Patient details','Verify OTP'].map((l,i)=>`<span class="${draft.step===i+1?'current':''}"><i>${i+1}</i>${l}</span>`).join('')}</div><div class="demo-notice">Demo only · Use sample information. No SMS or real appointment is sent.</div>`;}
function renderBooking(){
  let html=bookingHead();const week=currentWeek();
  if(draft.step===1){
    html+=`<form id="slot-form"><div class="calendar-top"><strong>Choose your day</strong><span>${dateLabel(week[0].key)} — ${dateLabel(week[6].key)} · IST</span></div><div class="week-grid">${week.map(d=>`<button type="button" class="day-box ${draft.date===d.key?'selected':''}" data-action="choose-day" data-id="${d.key}" ${d.past?'disabled':''} aria-pressed="${draft.date===d.key}"><span>${d.day}</span><strong>${d.number}</strong></button>`).join('')}</div><div class="slot-label">Available times <small>India Standard Time · Past and booked slots are unavailable</small></div><div class="time-grid">${SLOTS.map(t=>`<button type="button" class="time-box ${draft.time===t?'selected':''}" data-action="choose-time" data-id="${t}" ${!slotAvailable(draft.date,t,state.appointments)?'disabled':''} aria-pressed="${draft.time===t}">${timeLabel(t)}</button>`).join('')}</div><p id="slot-error" class="form-error" role="alert"></p><label for="mobile">Mobile number</label><div class="mobile-input"><span>+91</span><input id="mobile" name="phone" type="tel" inputmode="numeric" pattern="[6-9][0-9]{9}" maxlength="10" autocomplete="tel-national" placeholder="9000000000" value="${h(draft.phone)}" required></div><small class="field-help">Enter a 10-digit Indian mobile number for the demo.</small><button class="button primary full-width" type="submit">Continue to patient details ${icon('arrow')}</button></form>`;
  }else if(draft.step===2){html+=`<div class="selected-slot">${icon('calendar')} ${dateLabel(draft.date)} · ${timeLabel(draft.time)} <span>+91 ${h(draft.phone)}</span></div><form id="patient-form"><label>Patient name<input name="name" autocomplete="name" placeholder="e.g. Alex Demo" maxlength="80" value="${h(draft.name)}" required></label><label>Symptoms / reason for visit<textarea name="symptoms" rows="3" maxlength="1500" placeholder="Describe the concern you would like to discuss" required>${h(draft.symptoms)}</textarea></label><div class="dialog-actions">${btn('booking-back','← Back','type="button"')}<button class="button primary" type="submit">Generate demo OTP ${icon('arrow')}</button></div></form>`;
  }else{html+=`<div class="selected-slot">${icon('calendar')} ${dateLabel(draft.date)} · ${timeLabel(draft.time)}</div><p class="otp-intro">Verify the demo code for <strong>+91 ${h(draft.phone)}</strong>.</p><div class="demo-code">Demo OTP <strong>${otp}</strong><small>Shown here because SMS is not connected. Valid for 5 minutes.</small></div><form id="otp-form"><label for="otp">6-digit verification code</label><input id="otp" name="otp" class="otp-input" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="••••••"><p id="otp-error" role="alert" class="form-error"></p><button class="button primary full-width" type="submit">Verify & create demo appointment ${icon('check')}</button></form><div class="dialog-actions">${btn('booking-back','← Edit details')}${btn('resend-otp','Generate new demo code')}</div>`;}
  booking.innerHTML=html;booking.scrollTop=0;
}
function generateOTP(){const values=new Uint32Array(1);crypto.getRandomValues(values);otp=String(100000+(values[0]%900000));otpExpires=Date.now()+300000;otpAttempts=0;}
function cancelBooking(){booking.close();draft=null;otp=null;otpExpires=0;}
booking.addEventListener('cancel',event=>{event.preventDefault();cancelBooking();});
booking.addEventListener('click',event=>{if(event.target===booking){const r=booking.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)cancelBooking();}});
document.addEventListener('submit',event=>{
  const form=event.target;
  if(form.id==='slot-form'){event.preventDefault();draft.phone=form.elements.phone.value.trim();if(!slotAvailable(draft.date,draft.time,state.appointments)){q('#slot-error').textContent='Please choose an available time slot.';return;}draft.step=2;renderBooking();}
  if(form.id==='patient-form'){event.preventDefault();const data=new FormData(form);draft.name=String(data.get('name')).trim();draft.symptoms=String(data.get('symptoms')).trim();if(!draft.name||!draft.symptoms){notify('Please enter a patient name and symptoms.');return;}generateOTP();draft.step=3;renderBooking();}
  if(form.id==='otp-form'){event.preventDefault();const input=form.elements.otp.value;
    if(Date.now()>otpExpires){q('#otp-error').textContent='This code expired. Generate a new demo code.';return;}
    if(otpAttempts>=5){q('#otp-error').textContent='Too many attempts. Generate a new demo code.';return;}
    if(input!==otp){otpAttempts++;q('#otp-error').textContent='The code does not match. Try the demo code shown above.';return;}
    if(!slotAvailable(draft.date,draft.time,state.appointments)){q('#otp-error').textContent='This slot is no longer available. Edit your details and choose another slot.';return;}
    let patient=state.patients.find(p=>p.phone===draft.phone && p.name.toLowerCase()===draft.name.toLowerCase());
    if(!patient){patient={id:uid('SWA').slice(0,12).toUpperCase(),name:draft.name,phone:draft.phone,symptoms:draft.symptoms};state.patients.push(patient);}
    const visit={id:uid('VIS').slice(0,12).toUpperCase(),patientId:patient.id,date:draft.date,time:draft.time,symptoms:draft.symptoms,medicines:'To be recorded by the doctor.',notes:'',status:'confirmed',fee:500};
    state.appointments.push(visit);save();booking.close();draft=null;otp=null;showReceipt(visit.id);if(role!=='patient')renderWorkspace();
  }
});

function receiptHTML(visit){const p=state.patients.find(p=>p.id===visit.patientId);return `<article class="designer-receipt"><div class="receipt-top"><div class="brand">${icon('lotus')}<span>${h(state.hospital.toUpperCase())}<small>AYURVEDIC HOSPITAL</small></span></div><span>APPOINTMENT RECEIPT</span></div><div class="receipt-heading"><small>YOUR TIME TO FEEL WELL</small><h2 id="receipt-title">You’re on the calendar.</h2><p>Keep this little note for your visit.</p></div><div class="receipt-ref"><span>RECEIPT ${h(visit.id)}</span>${formatStatus(visit.status)}</div><div class="receipt-fields"><div><small>PATIENT</small><strong>${h(p?.name||'Patient removed')}</strong><span>${h(visit.patientId)}</span></div><div><small>WHEN</small><strong>${dateLabel(visit.date)}</strong><span>${timeLabel(visit.time)} · IST</span></div><div><small>MOBILE</small><strong>+91 ${h(p?.phone||'—')}</strong></div><div><small>VISIT</small><strong>Ayurvedic consultation</strong></div></div><div class="receipt-total"><span>Sample consultation fee</span><strong>₹${Number(visit.fee).toFixed(2)}</strong></div><div class="barcode" aria-hidden="true"></div><p class="receipt-disclaimer">DEMO RECEIPT · NOT A PAYMENT CONFIRMATION<br>No money collected. No real appointment or SMS sent.</p></article>`;}
function showReceipt(id){const visit=state.appointments.find(v=>v.id===id);if(!visit)return;receipt.innerHTML=`<button class="dialog-close" data-action="close-receipt" aria-label="Close receipt">×</button>${receiptHTML(visit)}<div class="receipt-actions">${btn('print-receipt','Print receipt',`data-id="${h(id)}"`)}${visit.status!=='cancelled'?btn('cancel-visit','Cancel appointment',`data-id="${h(id)}"`,'button danger-outline'):''}${btn('close-receipt','Done','','button primary')}</div>`;modal(receipt);}
function printHTML(html){q('#print-root').innerHTML=html;q('#print-root').setAttribute('aria-hidden','false');window.print();}
window.addEventListener('afterprint',()=>{q('#print-root').innerHTML='';q('#print-root').setAttribute('aria-hidden','true');});

function renderWorkspace(){
  const tabs=[['records','Patient records'],['appointments','Appointments'],['letterpad','Letterpad'],['site','Site controls'],...(role==='admin'?[['content','Content studio'],['trash','Deletion log']]:[])];
  q('#workspace').innerHTML=`<div class="workspace-heading"><div><div class="eyebrow">SWASTHYAM · ${role.toUpperCase()} WORKSPACE</div><h2>${role==='admin'?'Everything, in <em>your hands.</em>':'Welcome, Doctor.'}</h2></div><span class="staff-badge">${role==='admin'?'Full demo access':'Doctor access'} · Browser local</span></div><div class="workspace-tabs" role="group" aria-label="Workspace panels">${tabs.map(([id,label])=>`<button data-action="panel" data-id="${id}" aria-pressed="${panel===id}" class="${panel===id?'active':''}">${label}${id==='trash'?` <i>${state.trash.length}</i>`:''}</button>`).join('')}</div><div id="workspace-content"></div>`;
  if(panel==='records')renderRecords();if(panel==='appointments')renderAppointments();if(panel==='letterpad')renderLetterpad();if(panel==='site')renderSiteControls();if(panel==='content'&&role==='admin')renderContent();if(panel==='trash'&&role==='admin')renderTrash();
}
function renderRecords(){
  const patients=state.patients.filter(p=>`${p.name} ${p.id}`.toLowerCase().includes(search.toLowerCase()));
  const p=state.patients.find(p=>p.id===selectedPatient);
  if(!p){q('#workspace-content').innerHTML=`<div class="stat-strip"><div><strong>${state.patients.length}</strong><span>Demo patients</span></div><div><strong>${state.appointments.filter(a=>a.status==='confirmed').length}</strong><span>Active appointments</span></div><div><strong>${state.appointments.filter(a=>a.date===indiaDate()&&a.status!=='cancelled').length}</strong><span>Today’s visits</span></div></div><div class="panel-heading"><h3>${search?'Search results':'Your patients'}</h3><span>${patients.length} patient${patients.length===1?'':'s'} · Sample records</span></div><div class="patient-list">${patients.map(p=>{const visits=state.appointments.filter(a=>a.patientId===p.id);return `<button class="patient-row" data-action="patient" data-id="${h(p.id)}"><span class="avatar">${h(p.name.split(' ').map(n=>n[0]).slice(0,2).join(''))}</span><span><strong>${h(p.name)}</strong><small>${h(p.id)} · ${h(p.symptoms)}</small></span><span class="visit-count">${visits.length} visit${visits.length===1?'':'s'} ↗</span></button>`;}).join('')||'<div class="empty-state">No matching patients. Try a name or patient ID.</div>'}</div>`;return;}
  const visits=state.appointments.filter(a=>a.patientId===p.id).sort((a,b)=>b.date.localeCompare(a.date)||b.time.localeCompare(a.time));
  const visit=visits.find(v=>v.id===selectedVisit)||visits[0];selectedVisit=visit?.id;
  q('#workspace-content').innerHTML=`<div class="patient-heading"><div>${btn('all-patients','← All patients','','small-link')}<h3>${h(p.name)}</h3><p>${h(p.id)} · +91 ${h(p.phone)}</p></div><div class="dialog-actions">${btn('patient-note','New letterpad',`data-id="${h(p.id)}"`)}${btn('patient-prescriptions',`Prescriptions (${state.prescriptions.filter(rx=>rx.patientId===p.id).length})`,`data-id="${h(p.id)}"`)}${btn('remove-patient','Remove patient',`data-id="${h(p.id)}"`,'button danger-outline')}</div></div><div class="tickets-layout"><aside class="ticket-stack">${visits.map((v,i)=>`<button class="visit-ticket ${v.id===visit?.id?'selected':''}" data-action="visit" data-id="${h(v.id)}"><span class="ticket-top"><b>SWASTHYAM</b>${formatStatus(v.status)}</span><small>VISIT ${String(visits.length-i).padStart(2,'0')} · ${h(v.id)}</small><strong>${dateLabel(v.date)}</strong><span>${timeLabel(v.time)} · IST</span><div class="ticket-tear"></div><span class="ticket-bottom">${h(p.id)} <i>↗</i></span></button>`).join('')||'<p class="empty-state">No visits yet.</p>'}</aside><div class="visit-detail">${visit?visitHTML(p,visit):'<p>No visit selected.</p>'}</div></div>`;
}
function visitHTML(patient,v){return `<div class="panel-heading"><div><div class="eyebrow">PATIENT VISIT RECORD</div><h3>${dateLabel(v.date)}</h3></div>${formatStatus(v.status)}</div><div class="record-label">Symptoms</div><p class="record-value">${h(v.symptoms)}</p><form id="prescription-form" data-id="${h(v.id)}"><label>Medicines prescribed<textarea name="medicines" rows="4" maxlength="4000">${h(v.medicines)}</textarea></label><label>Consultation notes<textarea name="notes" rows="3" maxlength="4000">${h(v.notes)}</textarea></label><small class="field-help">Demo records only. Sample medication text is not clinical guidance.</small><div class="dialog-actions"><button type="submit" class="button primary">Save record ${icon('check')}</button>${btn('print-visit','Print record',`type="button" data-id="${h(v.id)}"`)}${btn('receipt','Receipt',`type="button" data-id="${h(v.id)}"`)}</div></form>${v.status!=='cancelled'?btn('cancel-visit','Cancel this appointment',`data-id="${h(v.id)}"`,'small-link danger-text'):''}`;}
function renderLetterpad(){
  const id=selectedPatient||'general',p=state.patients.find(p=>p.id===id);padDraft=freshLetterpad(selectedPatient);const note=padDraft;
  q('#workspace-content').innerHTML=`<div class="panel-heading"><div><div class="eyebrow">YOUR DIGITAL HOSPITAL LETTERPAD</div><h3>One sheet. Every thought.</h3><p>A fresh sheet each time. Choose a patient and Save to keep a prescription.</p></div><div>${btn('save-note','Save prescription','','button primary')}${btn('print-note','Print letterpad')}${btn('clear-note','Clear letterpad','','button danger-outline')}</div></div><div class="save-patient-row"><label for="save-patient">Save to patient</label><select id="save-patient"><option value="">Choose a patient</option>${state.patients.map(patient=>`<option value="${h(patient.id)}" ${patient.id===selectedPatient?'selected':''}>${h(patient.name)} · ${h(patient.id)}</option>`).join('')}</select><span>Unsaved work is discarded when you leave this sheet.</span></div><div class="letterpad"><div class="hospital-letterhead"><div class="brand">${icon('lotus')}<span>${h(state.hospital.toUpperCase())}<small>AYURVEDIC HOSPITAL</small></span></div><div class="hospital-letterhead-details"><strong>CONSULTATION LETTERPAD</strong><span>Doctor’s name & registration to be added</span><span>${h(state.address.text)} · Sample address</span></div></div><div class="patient-letterline"><span>Patient: <b>${p?h(p.name):'________________________'}</b></span><span>Date: <b>${dateLabel(indiaDate())}</b></span></div><div class="patient-letterline small"><span>ID: ${p?h(p.id):'General notes'}</span><span>DEMO · NOT A SIGNED PRESCRIPTION</span></div><div class="drawing-toolbar"><div class="writing-mode" role="group" aria-label="Letterpad writing tool">${btn('note-mode','T  Type','data-id="text" aria-pressed="true"','tool-button')}${btn('note-mode','✎  Pen / Stylus','data-id="pen" aria-pressed="false"','tool-button')}${btn('note-mode','⌫  Eraser','data-id="eraser" aria-pressed="false"','tool-button')}${btn('note-mode','▱  Ruler','data-id="ruler" aria-pressed="false"','tool-button')}</div><label>Ink <input id="pen-colour" type="color" value="#244c3a"></label><label>Width <select id="pen-width"><option value="2">Fine</option><option value="4" selected>Medium</option><option value="7">Bold</option></select></label></div><div class="letterpad-writing" data-mode="text"><label for="letterpad-text" class="sr-only">Letterpad text</label><textarea id="letterpad-text" maxlength="8000" placeholder="Start typing here. Select Pen / Stylus to write anywhere on this same sheet…">${h(note.text)}</textarea><canvas id="letterpad-canvas" width="1200" height="900" aria-label="Handwriting on the same letterpad. Choose Pen / Stylus to draw; choose Type for keyboard entry."></canvas></div><div class="letterpad-signature"><span>Care, with a personal touch.</span><span>Doctor’s signature __________________</span></div><div class="note-saved" id="note-saved" role="status">New sheet · Not saved. Click Save prescription to keep it.</div></div>`;
  setupCanvas(id,note);
}
function setupCanvas(id,note){
  const canvas=q('#letterpad-canvas'),ctx=canvas.getContext('2d');let drawing=null,lastPoint=null,frame=0;
  const base=document.createElement('canvas');base.width=canvas.width;base.height=canvas.height;
  const dirty=()=>{note.dirty=true;q('#note-saved').textContent='Unsaved changes · Click Save prescription to keep this sheet.';};
  const point=e=>{const r=canvas.getBoundingClientRect();return {x:(e.clientX-r.left)*canvas.width/r.width,y:(e.clientY-r.top)*canvas.height/r.height};};
  canvas.addEventListener('pointerdown',e=>{
    if(!can(role,'notes'))return;e.preventDefault();canvas.setPointerCapture(e.pointerId);
    const tool=q('.letterpad-writing').dataset.mode,p=point(e);lastPoint=p;
    drawing={tool,colour:q('#pen-colour').value,width:tool==='eraser'?32:Number(q('#pen-width').value),points:[p]};
    if(tool==='ruler'){base.getContext('2d').clearRect(0,0,base.width,base.height);base.getContext('2d').drawImage(canvas,0,0);}else paintStroke(ctx,drawing);
  });
  canvas.addEventListener('pointermove',e=>{
    if(!drawing)return;const p=point(e);
    if(drawing.tool==='ruler'){
      drawing.points=[drawing.points[0],p];
      if(!frame)frame=requestAnimationFrame(()=>{frame=0;if(!drawing)return;ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(base,0,0);paintStroke(ctx,drawing);});
    }else{drawing.points.push(p);paintStroke(ctx,{...drawing,points:[lastPoint,p]});lastPoint=p;}
  });
  const finish=()=>{if(!drawing)return;if(frame){cancelAnimationFrame(frame);frame=0;}if(drawing.tool==='ruler'){ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(base,0,0);paintStroke(ctx,drawing);}note.strokes.push(drawing);drawing=null;dirty();};
  canvas.addEventListener('pointerup',finish);canvas.addEventListener('pointercancel',finish);
  q('#letterpad-text').addEventListener('input',e=>{if(can(role,'notes')){note.text=e.target.value;dirty();}});
  q('#save-patient').addEventListener('change',e=>{note.patientId=e.target.value||null;selectedPatient=note.patientId;const p=state.patients.find(p=>p.id===selectedPatient);selectedVisit=null;q('.patient-letterline b').textContent=p?.name||'________________________';q('.patient-letterline.small>span').textContent=`ID: ${p?.id||'General notes'}`;dirty();});
}
function saveLetterpad(){
  if(!can(role,'prescriptions')||!padDraft)return;
  if(!padDraft.dirty&&padDraft.savedId){notify('This version is already saved.');return;}
  try{
    const patient=state.patients.find(p=>p.id===q('#save-patient').value);
    const rx=snapshotPrescription(padDraft,patient,{hospital:state.hospital,address:state.address,visitId:state.appointments.some(a=>a.id===selectedVisit&&a.patientId===patient.id)?selectedVisit:null});
    state.prescriptions.unshift(rx);const persisted=save();padDraft.savedId=rx.id;padDraft.dirty=false;
    q('#note-saved').textContent=`Prescription ${persisted?'saved':'kept in this tab only'} for ${patient.name} · ${new Date(rx.savedAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST`;
    notify(persisted?'Prescription saved. Find it in the patient’s Prescriptions.':'Prescription is available in this tab only; browser storage could not save it.');
  }catch(error){notify(error.message);}
}
function renderPrescriptions(patientId){
  const patient=state.patients.find(p=>p.id===patientId),sheets=state.prescriptions.filter(rx=>rx.patientId===patientId);
  if(!patient)return;
  window.showDetail(`<div class="detail-body"><div class="eyebrow">PATIENT PRESCRIPTIONS</div><h2 id="detail-title">${h(patient.name)}</h2><p>${h(patient.id)} · ${sheets.length} saved sheet${sheets.length===1?'':'s'}</p><div class="saved-prescriptions">${sheets.map(rx=>`<article class="saved-prescription"><div><strong>${h(new Date(rx.savedAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))} IST</strong><small>${h(rx.id)}${rx.visitId?` · ${h(rx.visitId)}`:''}</small><p>${h(rx.text.slice(0,130)||'Handwritten prescription')}${rx.text.length>130?'…':''}</p></div>${btn('view-prescription','Open',`data-id="${h(rx.id)}"`)}</article>`).join('')||'<p class="empty-state">No saved prescriptions yet. Open a new letterpad, choose this patient, and Save.</p>'}</div></div>`);
}
function prescriptionHTML(rx,image){
  return `<article class="print-letter"><div class="hospital-letterhead"><div class="brand">${icon('lotus')}<span>${h(rx.hospital.toUpperCase())}<small>AYURVEDIC HOSPITAL</small></span></div><div class="hospital-letterhead-details"><strong>CONSULTATION LETTERPAD</strong><span>Doctor’s name & registration to be added</span><span>${h(rx.address.text)} · Sample address</span><span>${dateLabel(rx.date)}</span></div></div><div class="patient-letterline"><span>Patient: <b>${h(rx.patientName)}</b></span><span>${h(rx.patientId||'General notes')}</span></div><div class="print-writing"><img class="print-drawing" src="${image}" alt="Handwritten prescription"><p class="preserve-lines">${h(rx.text)}</p></div><div class="letterpad-signature"><span>Care, with a personal touch.</span><span>Doctor’s signature __________________</span></div><p class="receipt-disclaimer">BROWSER-LOCAL DEMO · NOT A SIGNED PRESCRIPTION</p></article>`;
}
function prescriptionImage(rx){if(prescriptionImages.has(rx.id))return prescriptionImages.get(rx.id);const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=900;paintNote(canvas,rx.strokes);const image=canvas.toDataURL();prescriptionImages.set(rx.id,image);return image;}
function showPrescription(id){
  const rx=state.prescriptions.find(rx=>rx.id===id);if(!rx)return;
  q('#detail-content').innerHTML=`<div class="detail-body"><div class="panel-heading"><h2 id="detail-title">Saved prescription</h2><div>${btn('patient-prescriptions','← All saved',`data-id="${h(rx.patientId)}"`)}${btn('print-prescription','Print',`data-id="${h(id)}"`)}</div></div><div class="saved-sheet">${prescriptionHTML(rx,prescriptionImage(rx))}</div></div>`;
  q('#detail-dialog').scrollTop=0;
}

function renderAppointments(){
  const visits=[...state.appointments].sort((a,b)=>b.date.localeCompare(a.date)||a.time.localeCompare(b.time));
  q('#workspace-content').innerHTML=`<div class="panel-heading"><div><div class="eyebrow">YOUR APPOINTMENT DESK</div><h3>Every visit, at a glance.</h3><p>Browser-local demo appointments. Open a patient to review visit tickets and notes.</p></div>${btn('book','New demo appointment','','button primary')}</div><div class="appointment-desk">${visits.map(v=>{const p=state.patients.find(p=>p.id===v.patientId);return `<article class="appointment-row"><div class="appointment-date"><strong>${new Date(`${v.date}T12:00:00Z`).getUTCDate()}</strong><span>${new Date(`${v.date}T12:00:00Z`).toLocaleDateString('en-IN',{timeZone:'UTC',month:'short'})}</span></div><div><strong>${h(p?.name||'Patient removed')}</strong><small>${h(v.patientId)} · ${timeLabel(v.time)} IST · ${dateLabel(v.date)}</small></div>${formatStatus(v.status)}<div class="appointment-tools">${btn('patient','View patient',`data-id="${h(v.patientId)}"`,'small-link')}${btn('receipt','Receipt',`data-id="${h(v.id)}"`,'small-link')}${v.status!=='cancelled'?btn('cancel-visit','Cancel',`data-id="${h(v.id)}"`,'small-link danger-text'):''}</div></article>`;}).join('')||'<p class="empty-state">No appointments yet.</p>'}</div>`;
}
function adminVisibilityControls(){
  const toggle=(id,label,description)=>`<label class="toggle-card"><span><strong>${h(label)}</strong><small>${h(description)}</small></span><input type="checkbox" data-visibility="${h(id)}" data-control-label="${h(label)}" ${state.visibility[id]!==false?'checked':''}><span class="switch-track" aria-hidden="true"></span></label>`;
  const cards=[...qa('.treatment-card')].map((el,i)=>({id:`treatment-${i}`,title:q('h3',el).textContent})).concat([...qa('#journal-grid>article')].map((el,i)=>({id:`journal-${i}`,title:q('h3',el).textContent})),[...qa('.faq-list>details')].map((el,i)=>({id:`faq-${i}`,title:q('summary',el).textContent.replace('+','')})));
  return `<details class="manager-group"><summary>Navigation visibility · ${state.navigation.length} links</summary><div class="visibility-grid nested-controls">${state.navigation.map(n=>toggle(`nav:${n.id}`,n.label,'Show or hide this website navigation link.')).join('')}</div></details><details class="manager-group"><summary>Individual card & FAQ visibility</summary><div class="visibility-grid nested-controls">${cards.filter(c=>!removed('content',c.id)).map(c=>toggle(`content:${c.id}`,c.title,'Temporarily show or hide this item.')).join('')}${state.cards.map(c=>toggle(c.id,c.title,'Custom content card')).join('')}</div></details>`;
}
function renderSiteControls(){
  q('#workspace-content').innerHTML=`<div class="panel-heading"><div><div class="eyebrow">MAKE YOUR SITE YOUR OWN</div><h3>What visitors can see.</h3><p>Visibility changes take effect in the Patient view on this browser.</p></div></div><div class="visibility-grid">${(role==='admin'?state.sections.map(s=>[s.id,s.title,'Show or hide this section and its website links.']):[['approach','About Us','Also controls the original Our story link.'],['photos','Photos','Temporarily hide the photo gallery and its navigation link.']]).map(([id,title,desc])=>`<label class="toggle-card"><span><strong>${title}</strong><small>${desc}</small>${removed('section',id)?'<small>Section is in deletion log. Restore it first.</small>':''}</span><input type="checkbox" data-visibility="${id}" data-control-label="${h(title)}" ${state.visibility[id]!==false?'checked':''} ${removed('section',id)?'disabled':''}><span class="switch-track" aria-hidden="true"></span></label>`).join('')}</div>${role==='admin'?adminVisibilityControls():''}<div class="panel-heading"><div><h3>Photo library</h3><p>Removing a photo removes its appearances across this demo site.</p></div></div><div class="manage-photos">${state.photos.filter(p=>!removed('photo',p.id)).map(p=>`<article><img src="${h(p.src)}" alt="${h(p.title)}"><div><strong>${h(p.title)}</strong>${btn('remove-photo','Remove',`data-id="${p.id}"`,'small-link danger-text')}</div></article>`).join('')||'<p class="empty-state">No photos remain. Admin can restore them from the deletion log.</p>'}</div>${role==='admin'?`<div class="panel-heading"><h3>Hospital identity & address</h3></div><form id="settings-form" class="editor-form"><label>Hospital name<input name="hospital" maxlength="40" value="${h(state.hospital)}" required></label><label>Address heading<input name="title" maxlength="100" value="${h(state.address.title)}" required></label><label>Sample address<textarea name="address" maxlength="500" required>${h(state.address.text)}</textarea></label><label>Visiting hours<input name="hours" maxlength="120" value="${h(state.address.hours)}" required></label><button class="button primary" type="submit">Save details</button></form>`:''}`;
}
function renderContent(){
  const builtins=[...qa('.treatment-card')].map((el,i)=>({id:`treatment-${i}`,title:q('h3',el).textContent})).concat([...qa('#journal-grid>article')].map((el,i)=>({id:`journal-${i}`,title:q('h3',el).textContent})),[...qa('.faq-list>details')].map((el,i)=>({id:`faq-${i}`,title:q('summary',el).textContent.replace('+','')})));
  q('#workspace-content').innerHTML=`<div class="panel-heading"><div><div class="eyebrow">ADMIN · CONTENT STUDIO</div><h3>A living, editable website.</h3><p>Remove sections, individual cards, reviews, navigation, and photos. All removals enter the deletion log.</p></div></div><div class="content-columns"><div><h4>Add a content card</h4><form id="card-form" class="editor-form"><label>Title<input name="title" maxlength="100" required></label><label>Category<input name="category" maxlength="60" placeholder="e.g. Clinic updates"></label><label>Content<textarea name="text" maxlength="2000" required></textarea></label><button class="button primary" type="submit">Add card</button></form></div><div><h4>Add a navigation link</h4><form id="nav-form" class="editor-form"><label>Link label<input name="label" maxlength="40" required></label><label>Destination<select name="target">${state.sections.filter(s=>!removed('section',s.id)).map(s=>`<option value="${s.id}">${h(s.title)}</option>`).join('')}${state.cards.map(c=>`<option value="${h(c.id)}">${h(c.title)}</option>`).join('')}<option value="booking">Book an appointment</option></select></label><p class="field-help">Extra links automatically enter the More menu when the navbar fills.</p><button class="button primary" type="submit">Add navigation link</button></form></div></div><details class="manager-group" open><summary>Page sections</summary>${state.sections.filter(s=>!removed('section',s.id)).map(s=>manageRow(s.title,'remove-section',s.id)).join('')}</details><details class="manager-group"><summary>Existing cards & FAQs</summary>${builtins.filter(c=>!removed('content',c.id)).map(c=>manageRow(c.title,'remove-content',c.id)).join('')}</details><details class="manager-group"><summary>Navigation links</summary>${state.navigation.map(n=>manageRow(n.label,'remove-nav',n.id)).join('')}</details><details class="manager-group"><summary>Added content cards</summary>${state.cards.map(c=>`<div class="manage-row"><span>${h(c.title)}</span><div>${btn('edit-card','Edit',`data-id="${h(c.id)}"`,'small-link')}${btn('remove-card','Remove',`data-id="${h(c.id)}"`,'small-link danger-text')}</div></div>`).join('')||'<p>No custom cards yet.</p>'}</details><details class="manager-group"><summary>Review cards</summary>${state.reviews.map(r=>manageRow(r.name,'remove-review',r.id)).join('')}<form id="review-form" class="editor-form"><label>Sample reviewer name<input name="name" maxlength="70" required></label><label>Review text<textarea name="text" maxlength="1000" required></textarea></label><p class="field-help">All cards remain labelled as samples until a Google Reviews integration is connected.</p><button class="button primary">Add sample review</button></form></details>`;
}
function manageRow(label,action,id){return `<div class="manage-row"><span>${h(label)}</span>${btn(action,'Remove',`data-id="${h(id)}"`,'small-link danger-text')}</div>`;}
function renderTrash(){q('#workspace-content').innerHTML=`<div class="panel-heading"><div><div class="eyebrow">ADMIN · DELETION LOG</div><h3>A second chance for deleted items.</h3><p>Doctor and Admin removals are recorded here with time and role.</p></div></div><div class="trash-list">${state.trash.map(e=>`<article class="trash-row"><div><span class="trash-kind">${h(e.kind)}</span><strong>${h(trashLabel(e))}</strong><small>Removed by ${h(e.actor)} · ${new Date(e.at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST</small></div><div>${btn('restore','Restore',`data-id="${h(e.id)}"`)}${btn('purge','Delete permanently',`data-id="${h(e.id)}"`,'button danger-outline')}</div></article>`).join('')||'<div class="empty-state">Nothing in the deletion log. Removed items will appear here.</div>'}</div>`;}
function trashLabel(e){return e.payload.patient?.name||e.payload.item?.label||e.payload.item?.title||e.payload.item?.name||state.sections.find(s=>s.id===e.target)?.title||state.photos.find(p=>p.id===e.target)?.title||e.target;}

document.addEventListener('change',event=>{const el=event.target;if(el.matches('[data-visibility]')&&can(role,'visibility')){state.visibility[el.dataset.visibility]=el.checked;save();renderPublic();notify(`${el.dataset.controlLabel||'Content'} ${el.checked?'shown':'hidden'} in Patient view.`);}});
document.addEventListener('submit',event=>{
  const form=event.target,id=form.id;
  if(id==='prescription-form'){event.preventDefault();if(!can(role,'prescriptions'))return;const visit=state.appointments.find(v=>v.id===form.dataset.id);if(!visit)return;visit.medicines=form.elements.medicines.value;visit.notes=form.elements.notes.value;save();notify('Visit record saved in this browser.');}
  if(['settings-form','card-form','nav-form','review-form','edit-card-form'].includes(id)){
    event.preventDefault();if(role!=='admin')return;const data=Object.fromEntries(new FormData(form));
    if(Object.values(data).some(v=>typeof v==='string'&&!v.trim()) && !['card-form'].includes(id)){notify('Please complete each field.');return;}
    if(id==='settings-form'){state.hospital=data.hospital.trim();state.address={title:data.title.trim(),text:data.address.trim(),hours:data.hours.trim()};}
    if(id==='card-form'){if(!data.title.trim()||!data.text.trim())return;state.cards.push({id:uid('card'),title:data.title.trim(),text:data.text.trim(),category:data.category.trim()});}
    if(id==='nav-form')state.navigation.push({id:uid('nav'),label:data.label.trim(),target:data.target,custom:true});
    if(id==='review-form')state.reviews.push({id:uid('review'),name:`${data.name.trim()} · Sample`,text:data.text.trim()});
    if(id==='edit-card-form'){const card=state.cards.find(c=>c.id===form.dataset.id);if(card){card.title=data.title;card.text=data.text;}q('#detail-dialog').close();}
    save();renderPublic();renderWorkspace();notify('Content updated in this browser.');
  }
});

document.addEventListener('click',async event=>{
  const control=event.target.closest('[data-action]');if(!control)return;
  const action=control.dataset.action,id=control.dataset.id;
  if(action==='keep'){finishConfirm(false);return;}
  if(action==='book'){openBooking();return;}
  if(action==='choose-condition'){selectedCondition=id;runSearch();return;}
  if(action==='symptom-book'){const item=matchSymptoms(search).find(c=>c.id===selectedCondition);openBooking(item?.name,search+(item?`\nDiscussion topic (unconfirmed): ${item.name}`:''));return;}
  if(action==='cancel-booking'){await cancelBooking();return;}
  if(action==='choose-day'){draft.phone=q('#mobile')?.value||draft.phone;draft.date=id;draft.time='';renderBooking();return;}
  if(action==='choose-time'){draft.phone=q('#mobile')?.value||draft.phone;draft.time=id;renderBooking();return;}
  if(action==='booking-back'){if(draft.step===2){draft.name=q('[name="name"]',booking).value;draft.symptoms=q('[name="symptoms"]',booking).value;}draft.step--;otp=null;renderBooking();return;}
  if(action==='resend-otp'){generateOTP();renderBooking();return;}
  if(action==='close-receipt'){receipt.close();return;}
  if(action==='print-receipt'){const v=state.appointments.find(v=>v.id===id);if(v)printHTML(receiptHTML(v));return;}
  if(action==='cancel-visit'){
    const v=state.appointments.find(v=>v.id===id);if(!v)return;
    if(await askDelete('Cancel this appointment?','Type delete to cancel this demo appointment. Admin can restore it from the deletion log.')){softDelete(state,'appointment',id,role);save();if(receipt.open){receipt.close();showReceipt(id);}if(role!=='patient')renderWorkspace();notify('Appointment cancelled. A record is in the deletion log.');}return;
  }
  if(action==='view-photo'){const p=state.photos.find(p=>p.id===id);if(p&&!removed('photo',id))window.showDetail(`<div class="detail-image full-photo"><img src="${h(p.src)}" alt="${h(p.title)}"></div><div class="detail-body"><h2 id="detail-title">${h(p.title)}</h2><p>Placeholder photo for the Swasthyam website.</p></div>`);return;}
  if(role==='patient')return;
  if(action==='note-mode'){q('.letterpad-writing').dataset.mode=id;qa('[data-action="note-mode"]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.id===id)));return;}
  if(action==='panel'){if(['content','trash'].includes(id)&&role!=='admin')return;panel=id;renderWorkspace();window.scrollTo({top:0,behavior:'instant'});}
  if(action==='patient'){panel='records';selectedPatient=id;selectedVisit=null;renderWorkspace();}
  if(action==='all-patients'){selectedPatient=null;renderWorkspace();}
  if(action==='visit'){selectedVisit=id;renderRecords();}
  if(action==='patient-note'){selectedPatient=id;panel='letterpad';renderWorkspace();}
  if(action==='patient-prescriptions'){renderPrescriptions(id);return;}
  if(action==='view-prescription'){showPrescription(id);return;}
  if(action==='print-prescription'){const rx=state.prescriptions.find(rx=>rx.id===id);if(rx)printHTML(prescriptionHTML(rx,prescriptionImage(rx)));return;}
  if(action==='save-note'){saveLetterpad();return;}
  if(action==='receipt')showReceipt(id);
  if(action==='print-visit'){const v=state.appointments.find(a=>a.id===id),p=state.patients.find(p=>p.id===v?.patientId);if(v&&p)printHTML(`<article class="print-letter"><div class="letterhead"><h2>${h(state.hospital)}<small>AYURVEDIC HOSPITAL · DEMO VISIT RECORD</small></h2><span>${dateLabel(v.date)} · ${timeLabel(v.time)}</span></div><h3>${h(p.name)}</h3><p>Patient ${h(p.id)} · Visit ${h(v.id)}</p><h4>Symptoms</h4><p>${h(v.symptoms)}</p><h4>Medicines prescribed</h4><p class="preserve-lines">${h(v.medicines)}</p><h4>Notes</h4><p class="preserve-lines">${h(v.notes||'—')}</p><p class="receipt-disclaimer">DEMO RECORD · NOT A VALID MEDICAL PRESCRIPTION</p></article>`);}
  if(action==='print-note'){if(!padDraft)return;const p=state.patients.find(p=>p.id===padDraft.patientId);printHTML(prescriptionHTML({hospital:state.hospital,address:state.address,date:indiaDate(),patientName:p?.name||'General notes',patientId:p?.id||'',text:padDraft.text},q('#letterpad-canvas').toDataURL()));}
  if(action==='clear-note'){if(!padDraft||(!padDraft.text&&!padDraft.strokes.length)){notify('The letterpad is already empty.');return;}if(await askDelete('Clear this sheet?','Only this open draft will be cleared. Saved prescriptions will stay in the patient’s record.')){renderLetterpad();}}
  const kinds={'remove-patient':'patient','remove-photo':'photo','remove-section':'section','remove-content':'content','remove-nav':'nav','remove-card':'card','remove-review':'review'};
  if(kinds[action]){
    const kind=kinds[action];if(!can(role,({patient:'patients',photo:'photos'})[kind]||'content'))return;
    if(await askDelete(`Remove this ${kind==='nav'?'navigation link':kind}?`)){softDelete(state,kind,id,role);if(kind==='patient'&&selectedPatient===id)selectedPatient=null;save();renderPublic();renderWorkspace();notify('Removed. Admin can restore it from the deletion log.');}
  }
  if(action==='restore'&&role==='admin'){try{restoreEntry(state,id);save();renderPublic();renderWorkspace();notify('Item restored.');}catch(error){notify(error.message);}}
  if(action==='purge'&&role==='admin'){if(await askDelete('Delete permanently?','This removes the archived copy from this browser. It cannot be restored afterwards. Type delete to continue.')){state.trash=state.trash.filter(e=>e.id!==id);save();renderWorkspace();notify('Archived item permanently deleted.');}}
  if(action==='edit-card'&&role==='admin'){const card=state.cards.find(c=>c.id===id);if(card)window.showDetail(`<div class="detail-body"><h2 id="detail-title">Edit content card</h2><form id="edit-card-form" data-id="${h(id)}" class="editor-form"><label>Title<input name="title" maxlength="100" value="${h(card.title)}" required></label><label>Content<textarea name="text" maxlength="2000" required>${h(card.text)}</textarea></label><button class="button primary">Save card</button></form></div>`);}
});

// Refresh the calendar across midnight/week boundaries, including a tab left open.
let renderedWeek=currentWeek()[0].key;
function refreshCalendar(){const key=currentWeek()[0].key;if(draft&&draft.step===1){draft.phone=q('#mobile')?.value||draft.phone;if(key!==renderedWeek){draft.date=currentWeek().find(d=>!d.past)?.key;draft.time='';}renderBooking();}renderedWeek=key;}
setInterval(refreshCalendar,60000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshCalendar();});
setInterval(()=>{if(role!=='patient'||document.hidden||q('dialog[open]')||matchMedia('(prefers-reduced-motion: reduce)').matches)return;const visible=window.SwasthyamSlides.slides.map((s,i)=>({s,i})).filter(({s})=>!removed('photo',s.image));if(visible.length<2)return;const current=q('#hero-image').getAttribute('src');const index=visible.findIndex(({s})=>current.endsWith(`${s.image}.jpg`));window.SwasthyamSlides.showSlide(visible[(index+1)%visible.length].i);},6500);
renderPublic();setRole('patient');
