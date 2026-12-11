import {t} from './i18n';
import {useState} from 'react';
import {Field,Icon,Modal,type Run} from './components';
import {TimePicker} from './TimePicker';
import type {CalendarEvent,References} from './types';

const durationPresets=Array.from({length:24},(_,i)=>(i+1)*30);
const longestPreset=durationPresets.at(-1)!;

function durationLabel(minutes:number){
  const hours=Math.floor(minutes/60),remainder=minutes%60;
  return [hours&&`${hours} h`,remainder&&`${remainder} min`].filter(Boolean).join(' ');
}

export function EventEditor({date,event,refs,run,busy,onClose,embedded=false}:{date:string;event:CalendarEvent|null;refs:References;run:Run;busy:boolean;onClose:()=>void;embedded?:boolean}){
  const hours=refs.settings.find(s=>s.key==='schedule_hours')?.value??{start:8,end:21};
  const first=hours.start*60,last=hours.end*60;
  const [draft,setDraft]=useState<CalendarEvent>(()=>{
    const start=Math.max(first,Math.min(600,last-15));
    return event?{...event}:{id:crypto.randomUUID(),date,start_minute:start,end_minute:Math.min(start+60,last),description:'',revision:1};
  });
  const [moving,setMoving]=useState(false);
  const [customHours,setCustomHours]=useState<string|null>(null);
  const [keepDuration,setKeepDuration]=useState(false);
  const duration=draft.end_minute-draft.start_minute;
  const maxDuration=last-draft.start_minute;
  const latestStart=keepDuration?last-duration:last-1;
  const quarterHours=Array.from({length:(last-first)/15+1},(_,i)=>first+i*15);
  const starts=[...new Set([...quarterHours,draft.start_minute])].filter(m=>m>=first&&m<=latestStart).sort((a,b)=>a-b);
  const ends=[...new Set([...quarterHours.filter(m=>m>draft.start_minute),...(draft.end_minute>draft.start_minute&&draft.end_minute<=last?[draft.end_minute]:[])])].sort((a,b)=>a-b);
  const showCustomHours=customHours!==null||duration>longestPreset;
  function setDuration(minutes:number){
    setKeepDuration(true);
    setDraft(d=>({...d,end_minute:d.start_minute+minutes}));
  }
  function changeStart(start:number){
    if(start===draft.start_minute)return;
    if(!keepDuration){
      setCustomHours(null);
      setDraft(d=>({...d,start_minute:start,end_minute:d.end_minute>start?d.end_minute:Math.min(start+15,last)}));
      return;
    }
    if(customHours!==null){
      const hours=Number(customHours);
      if(hours>maxDuration/60)setCustomHours('');
      else if(hours>(last-start)/60)setCustomHours(String(duration/60));
    }
    setDraft(d=>({...d,start_minute:start,end_minute:start+duration}));
  }
  const form=<form onSubmit={async e=>{
      e.preventDefault();
      if(await run('hb_save_event',{p_expected_revision:event?.revision??null,p_event:{id:draft.id,date:draft.date,
        start_minute:draft.start_minute,end_minute:draft.end_minute,description:draft.description}}))onClose();
    }}><fieldset disabled={busy}>
      {moving&&<Field label={t("Data")}><input className="form-input" type="date" required value={draft.date} onChange={e=>setDraft(d=>({...d,date:e.target.value}))}/></Field>}
      <div className="form-row"><Field label={t("Czas rozpoczęcia")}><TimePicker label={t('Czas rozpoczęcia')} value={draft.start_minute} times={starts} disabled={busy}
        onChange={changeStart}/></Field>
        <Field label={t("Czas zakończenia")}><TimePicker label={t('Czas zakończenia')} value={draft.end_minute} times={ends} disabled={busy} alignEnd
          onChange={end=>{
            if(end===draft.end_minute)return;
            setCustomHours(null);
            setKeepDuration(false);
            setDraft(d=>({...d,end_minute:end}));
          }}/></Field></div>
      <div className="form-row">
        <Field label={t("Czas trwania")}><select className="form-input" value={showCustomHours?'custom':duration} onChange={e=>{
          if(e.target.value==='custom'){
            setCustomHours('');
          }else{
            setCustomHours(null);
            setDuration(Number(e.target.value));
          }
        }}>
          {!showCustomHours&&!durationPresets.includes(duration)&&<option value={duration}>{durationLabel(duration)}</option>}
          {durationPresets.map(minutes=><option key={minutes} value={minutes} disabled={minutes>maxDuration}>{durationLabel(minutes)}</option>)}
          <option value="custom">{t("Własny czas")}</option>
        </select></Field>
        {showCustomHours&&<Field label={t("Liczba godzin")}><input className="form-input" type="number" inputMode="decimal" required step="any"
          min={1/60} max={maxDuration/60} value={customHours??duration/60} onChange={e=>{
            const input=e.currentTarget;
            setCustomHours(input.value);
            if(input.validity.valid)setDuration(Math.round(input.valueAsNumber*60));
          }}/></Field>}
      </div>
      <Field label={t("Opis")}><textarea className="form-input" rows={3} required maxLength={2000} value={draft.description} onChange={e=>setDraft(d=>({...d,description:e.target.value}))}/></Field>
      <div className="btn-group modal-actions">
        {event&&<><button type="button" className="btn btn-danger btn-sm" aria-label={t("Usuń wydarzenie")} onClick={async()=>{
          if(confirm(t("Usunąć wydarzenie „{0}” z {1}? Wpis pozostanie w historii zmian.",event.description,event.date))&&
            await run('hb_delete_event',{p_event_id:event.id,p_expected_revision:event.revision}))onClose();
        }}><Icon name="delete"/>{t("Usuń")}</button>
        <button type="button" className="btn btn-secondary btn-sm" aria-pressed={moving} onClick={()=>setMoving(v=>!v)}><Icon name="calendar_month"/>{t("Przenieś")}</button></>}
        <button type="submit" className="btn btn-primary btn-sm" style={{marginLeft:'auto'}}><Icon name="check"/>{busy?t("Zapisywanie…"):event?t("Aktualizuj"):t("Utwórz")}</button>
      </div>
    </fieldset></form>;
  return embedded?form:<Modal title={event?t("Edytuj wydarzenie"):t("Nowe wydarzenie")} className="lesson-editor event-editor" onClose={onClose} busy={busy}>{form}</Modal>;
}
