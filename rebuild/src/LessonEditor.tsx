import {t,getLocale} from './i18n';
import {useEffect,useId,useRef,useState} from 'react';
import type {Booking,Lesson,LessonReferences} from './types';
import {Field,Icon,Modal,type Run} from './components';
import {minuteTime} from './dates';
import {TimePicker} from './TimePicker';
type DraftBooking=Booking&{rowId:string};
type DraftLesson=Omit<Lesson,'bookings'>&{bookings:DraftBooking[]};
const clientKey=(name:string)=>name.trim().toLocaleLowerCase('pl');
function newBooking(clientId=''):DraftBooking{const id=crypto.randomUUID();return {id,rowId:id,client_id:clientId,horse_id:null,instructor_id:null,billing_mode:'cash',units:1,cash_amount:140,attendance:'unknown',removed:false,review_status:'pending',revision:1};}
function ClientInput({id,label,className,clients,name,duplicate,onSelect}:{id?:string;label:string;className:string;clients:LessonReferences['clients'];name:string;duplicate:boolean;onSelect:(id:string,name:string)=>void}){
  const listId=useId(),input=useRef<HTMLInputElement>(null);
  useEffect(()=>{input.current?.setCustomValidity(duplicate?t("Ten klient jest już uczestnikiem lekcji."):name&&!name.trim()?t("Wpisz imię klienta..."):'');},[name,duplicate]);
  return <><input ref={input} id={id} type="text" className={className} required maxLength={200} aria-label={label}
    placeholder={t("Wpisz imię klienta...")} autoComplete="off" list={listId} value={name} onChange={e=>{
      const value=e.target.value,client=clients.find(c=>clientKey(c.name)===clientKey(value));
      onSelect(client?.id??'',value);
    }}/><datalist id={listId}>{clients.map(c=><option key={c.id} value={c.name}/>)}</datalist></>;
}
function Switch({label,checked,disabled=false,onChange,title}:{label:string;checked:boolean;disabled?:boolean;onChange:()=>void;title?:string}){
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} title={title}
    className={`toggle ${checked?'active':''}`.trim()} onClick={onChange}/>;
}
export function LessonEditor({date,lesson,refs,run,busy,onClose,embedded=false,proposing=false}:{date:string;lesson:Lesson|null;refs:LessonReferences;run:Run;busy:boolean;onClose:()=>void;embedded?:boolean;proposing?:boolean}){
  const hours=refs.settings.find(s=>s.key==='schedule_hours')?.value??{start:8,end:21};
  const startMinute=hours.start*60,endMinute=hours.end*60;
  const defaultStart=Math.max(startMinute,Math.min(refs.last_lesson_start_minute??600,endMinute-15));
  const [draft,setDraft]=useState<DraftLesson>(()=>lesson?{...structuredClone(lesson),bookings:lesson.bookings.map(b=>({...b,rowId:b.id}))}:{
    id:crypto.randomUUID(),date,start_minute:defaultStart,duration_minutes:60,title:'',kind:'individual',instructor_id:null,
    status:'scheduled',notes:'',revision:1,series_id:null,occurrence_date:null,bookings:[newBooking()]});
  const [repeat,setRepeat]=useState(false),[weeks,setWeeks]=useState('8'),[moving,setMoving]=useState(false);
  const description=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{const input=description.current;if(input){input.style.height='auto';input.style.height=input.scrollHeight+'px';}},[draft.kind,draft.notes,moving]);
  const active=draft.bookings.filter(b=>!b.removed),individual=draft.kind==='individual',custom=draft.kind==='custom';
  const canDelete=!proposing&&lesson&&lesson.bookings.every(b=>b.review_status==='pending'&&!b.last_decision_id);
  const currentInRange=draft.start_minute>=startMinute&&draft.start_minute<endMinute;
  const startTimes=[...new Set([...Array.from({length:(endMinute-startMinute)/15},(_,i)=>startMinute+i*15),
    ...(currentInRange?[draft.start_minute]:[])])].sort((a,b)=>a-b);
  const durations=[...new Set([30,45,60,90,120,draft.duration_minutes])].sort((a,b)=>a-b);
  function change(key:keyof Lesson,value:unknown){setDraft(d=>({...d,[key]:value}));}
  function booking(id:string,key:keyof Booking,value:unknown){setDraft(d=>({...d,bookings:d.bookings.map(b=>b.id===id?{...b,[key]:value}:b)}));}
  function clientSelect(b:DraftBooking,label:string){const name=b.client_name??refs.clients.find(c=>c.id===b.client_id)?.name??'';
    if(custom)return <input className="form-input participant-name-input" aria-label={label} required maxLength={200}
      placeholder={t("Wpisz imię klienta...")} autoComplete="off" value={name} onChange={e=>{
        const value=e.target.value;
        setDraft(d=>({...d,bookings:d.bookings.map(x=>x.rowId===b.rowId?{...x,client_name:value}:x)}));
        e.target.setCustomValidity(value&&!value.trim()?t("Wpisz imię klienta..."):'');
      }}/>;
    return <ClientInput key={b.rowId} className={`form-input ${individual?'':'participant-name-input'}`.trim()} label={label} name={name}
    duplicate={Boolean(name.trim())&&active.some(other=>other.rowId!==b.rowId&&clientKey(other.client_name??refs.clients.find(c=>c.id===other.client_id)?.name??'')===clientKey(name))}
    clients={refs.clients.filter(x=>(!x.archived||x.id===b.client_id)&&!active.some(other=>other.rowId!==b.rowId&&other.client_id===x.id))} onSelect={(cid,name)=>{
    const original=lesson?.bookings.find(x=>x.client_id===cid);
    const billingMode=original?.billing_mode??(refs.clients.find(c=>c.id===cid)?.has_credit_deduction?'package':'cash');
    setDraft(d=>({...d,bookings:d.bookings.map(x=>x.rowId===b.rowId?{...x,id:original?.id??(x.client_id&&x.client_id!==cid?crypto.randomUUID():x.id),client_id:cid,client_name:name,
      billing_mode:x.client_id===cid?x.billing_mode:billingMode,review_status:'pending',revision:1}:x)}));
  }}/>;}
  function horseSelect(b:Booking){return <select className="form-input participant-horse-select" aria-label={t("Koń")} value={b.horse_id??''} onChange={e=>booking(b.id,'horse_id',e.target.value||null)}>
    <option value="">{individual?t("Wybierz konia..."):t("Brak konia")}</option>{refs.horses.filter(x=>!x.archived||x.id===b.horse_id).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>;}
  function instructorSelect(value:string|null,onChange:(id:string|null)=>void,label=t("Instruktor"),participant=false){return <select aria-label={label} className={`form-input ${participant?'participant-horse-select':''}`.trim()} value={value??''} onChange={e=>onChange(e.target.value||null)}>
    <option value="">{t("Brak instruktora")}</option>{refs.instructors.filter(x=>!x.archived||x.id===value).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>;}
  function startSelect(){return <TimePicker label={t('Czas rozpoczęcia')} value={draft.start_minute} times={startTimes}
    disabled={busy} onChange={minute=>change('start_minute',minute)}/>;}
  const repeatControl=<div className="lesson-repeat-control">
    <div className="toggle-row lesson-repeat-row"><span>{t("Powielaj")}</span>
      {repeat&&<label className="lesson-repeat-count"><input aria-label={lesson?t("Dodatkowe tygodnie"):t("Liczba tygodni")} type="number" inputMode="numeric" className="form-input lesson-repeat-weeks" required min="1" max={lesson?'52':'53'} step="1" value={weeks} onChange={e=>setWeeks(e.target.value)}/><span>{t("tyg.")}</span></label>}
      <Switch label={t("Powielaj")} checked={repeat} onChange={()=>setRepeat(x=>!x)}/>
    </div>
    {repeat&&<small>{lesson?t("Dodatkowe jazdy co tydzień po tej lekcji, z danymi z formularza."):t("Łączna liczba lekcji, wliczając pierwszą.")}</small>}
  </div>;
  async function submit(e:React.FormEvent){
    e.preventDefault();
    const payload={...draft,instructor_id:custom?null:draft.instructor_id,bookings:active.map(b=>({id:b.id,client_id:custom?null:b.client_id||null,...(custom||!b.client_id?{client_name:(b.client_name??refs.clients.find(c=>c.id===b.client_id)?.name)?.trim()}:{}),horse_id:b.horse_id,instructor_id:custom?b.instructor_id:null,
      ...(proposing?(custom?{cash_amount:b.cash_amount}:{}):{billing_mode:custom?'cash':b.billing_mode,units:1,cash_amount:b.cash_amount,attendance:b.attendance})}))};
    const ok=repeat&&!moving?await run('hb_duplicate_lesson',{p_lesson:payload,p_expected_revision:lesson?.revision??null,p_weeks:Number(weeks)})
      :await run('hb_save_lesson',{p_expected_revision:lesson?.revision??null,p_lesson:payload});
    if(ok)onClose();
  }
  async function deleteLesson(){
    if(!lesson)return;
    const name=lesson.title||lesson.bookings.find(b=>!b.removed)?.client_name||t("Lekcja");
    if(confirm(t("Usunąć lekcję „{0}” z {1} o {2}? Zniknie z kalendarza i przeglądu kredytów. Pełny wpis pozostanie w historii zmian.",name,lesson.date,minuteTime(lesson.start_minute)))&&
      await run('hb_delete_lesson',{p_lesson_id:lesson.id,p_expected_revision:lesson.revision}))onClose();
  }
  if(moving)return <Modal key="move" title={t("Przenieś lekcję")} className="lesson-editor" onClose={()=>setMoving(false)} busy={busy}>
    <form onSubmit={submit}><fieldset disabled={busy}>
      <Field label={t("Data")}><input className="form-input" type="date" required value={draft.date} onChange={e=>change('date',e.target.value)}/></Field>
      <Field label={t("Czas rozpoczęcia")}>{startSelect()}</Field>
      <div className="btn-group modal-actions"><button type="button" className="btn btn-secondary btn-sm" onClick={()=>setMoving(false)}>{t("Wróć")}</button>
        <button type="submit" className="btn btn-primary btn-sm"><Icon name="calendar_month"/>{busy?t("Zapisywanie…"):proposing?t("Zaproponuj zmianę"):t("Przenieś")}</button></div>
    </fieldset></form>
  </Modal>;
  const created=lesson?.created_at?new Date(lesson.created_at):null;
  const form=<form onSubmit={submit}><fieldset disabled={busy}>
      {lesson?.is_last_in_series&&<div className="lesson-series-notice" role="status">
        <div className="lesson-series-notice-title"><Icon name="flag"/><strong>{t("Ostatnia jazda w serii")}</strong></div>
      </div>}
      <div className="lesson-type-switch">{(['individual','group','custom'] as const).map(kind=><button key={kind} className={`lesson-type-btn ${draft.kind===kind?'active':''}`} type="button" onClick={()=>{
        if(kind===draft.kind)return;
        setDraft(d=>({...d,kind,start_minute:defaultStart,duration_minutes:60,
          title:'',notes:'',instructor_id:null,instructor_name:undefined,instructor_color:undefined,bookings:[newBooking()]}));
        setRepeat(false);setWeeks('8');
      }}>{kind==='individual'?t("Indywidualna"):kind==='group'?t("Grupowa"):t("Niestandardowa")}</button>)}</div>
      <div className="form-row"><Field label={t("Czas rozpoczęcia")}>{startSelect()}</Field>
        <Field label={t("Czas trwania")}><select className="form-input" value={draft.duration_minutes} onChange={e=>change('duration_minutes',Number(e.target.value))}>
          {durations.map(minutes=><option key={minutes} value={minutes}>{minutes} min</option>)}</select></Field></div>
      {!custom&&!individual&&<Field label={t("Instruktor")}>{instructorSelect(draft.instructor_id,id=>change('instructor_id',id))}</Field>}
      {individual?<>
        <Field label={t("Imię klienta")}>{clientSelect(active[0],t("Imię klienta"))}</Field>
        <Field label={t("Instruktor")}>{instructorSelect(draft.instructor_id,id=>change('instructor_id',id))}</Field>
        <Field label={t("Koń")}>{horseSelect(active[0])}</Field>
        {!proposing&&repeatControl}
        {!proposing&&<div className="toggle-row"><span>{t("Tryb karnetu")}</span><Switch label={t("Tryb karnetu")} checked={active[0].billing_mode==='package'}
          onChange={()=>booking(active[0].id,'billing_mode',active[0].billing_mode==='package'?'cash':'package')}/></div>}
      </>:<>
        {!proposing&&repeatControl}
        {custom&&<Field label={t("Opis")}><textarea ref={description} className="form-input lesson-description" rows={1} value={draft.notes} onChange={e=>change('notes',e.target.value)}/></Field>}
        <div className="form-group"><label>{t("Klienci w grupie")}</label><div className="group-participants">{active.map(b=><div className="participant-row" key={b.rowId}>
          <div className={`participant-row-top ${custom?'custom-participant-top':''}`.trim()}>{clientSelect(b,t('Klient'))}
            {custom&&<div className="participant-cost"><input className="form-input" aria-label={t("Cena (zł)")} type="number" min="0" step="0.01" required value={b.cash_amount} onChange={e=>booking(b.id,'cash_amount',Number(e.target.value))}/><span>{t("zł")}</span></div>}
          </div><div className="participant-row-bottom">
            {custom&&instructorSelect(b.instructor_id,id=>booking(b.id,'instructor_id',id),t("Instruktor uczestnika"),true)}
            {horseSelect(b)}<button type="button" className="btn btn-secondary btn-sm participant-remove-btn" aria-label={t("Usuń uczestnika")} disabled={active.length===1} onClick={()=>booking(b.id,'removed',true)}><Icon name="close"/></button>
            {!proposing&&!custom&&<div className="participant-package-control"><span className="participant-package-label">{t("Karnet")}</span><Switch label={t("Tryb karnetu")} checked={b.billing_mode==='package'}
              onChange={()=>booking(b.id,'billing_mode',b.billing_mode==='package'?'cash':'package')}/></div>}
          </div></div>)}</div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={()=>setDraft(d=>({...d,bookings:[...d.bookings,newBooking()]}))}><Icon name="add"/>{t("Dodaj uczestnika")}</button>
        </div>
      </>}
      {created&&Number.isFinite(created.getTime())&&<div className="lesson-creation-meta">{t("Utworzono")} {new Intl.DateTimeFormat(getLocale(),{timeZone:'Europe/Warsaw',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(created)}</div>}
      <div className="btn-group modal-actions">
        {canDelete&&<button type="button" className="btn btn-danger btn-sm" aria-label={t("Usuń lekcję")} onClick={()=>void deleteLesson()}><Icon name="delete"/>{t("Usuń")}</button>}
        {lesson&&<><button type="button" className="btn btn-secondary btn-sm" aria-label={lesson.status==='cancelled'?t("Przywróć lekcję"):t("Odwołaj lekcję")} onClick={async()=>{
          if(await run('hb_cancel_lesson',{p_lesson_id:lesson.id,p_expected_revision:lesson.revision,p_cancelled:lesson.status!=='cancelled'}))onClose();
        }}><Icon name={lesson.status==='cancelled'?'restore':'cancel'}/>{lesson.status==='cancelled'?t("Przywróć"):t("Odwołaj")}</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={()=>setMoving(true)}><Icon name="calendar_month"/>{t("Przenieś")}</button></>}
        <button className="btn btn-primary btn-sm" type="submit" style={{marginLeft:'auto'}}><Icon name="check"/>{busy?t("Zapisywanie…"):proposing?t("Zaproponuj zmianę"):repeat&&lesson?t("Zapisz i powiel"):lesson?t("Aktualizuj"):t("Utwórz")}</button>
      </div>
    </fieldset></form>;
  return embedded?form:<Modal key="editor" title={lesson?t("Edytuj lekcję"):t("Nowa jazda")} className="lesson-editor" onClose={onClose} busy={busy}>{form}</Modal>;
}
