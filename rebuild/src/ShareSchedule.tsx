import {useEffect,useState} from 'react';
import {rpc,errorMessage} from './api';
import {Field,Icon,Modal} from './components';
import {minuteTime,today} from './dates';
import {t} from './i18n';
import type {Lesson,References} from './types';

export function ShareSchedule({refs,onClose}:{refs:References;onClose:()=>void}){
  const [instructor,setInstructor]=useState(''),[date,setDate]=useState(today);
  const [result,setResult]=useState<{date:string;lessons:Lesson[]}|null>(null),[error,setError]=useState('');
  const [copying,setCopying]=useState(false),[copyError,setCopyError]=useState('');
  useEffect(()=>{
    let active=true;
    setResult(null);setError('');setCopyError('');
    if(instructor&&date)rpc<{lessons:Lesson[]}>('hb_calendar',{p_from:date,p_to:date})
      .then(data=>{if(active)setResult({date,lessons:data.lessons});})
      .catch(e=>{if(active)setError(errorMessage(e));});
    return()=>{active=false;};
  },[date,instructor]);
  const selected=refs.instructors.find(i=>i.id===instructor);
  const ready=Boolean(selected&&date&&result?.date===date&&!error);
  const text=ready?result!.lessons.filter(l=>l.date===date&&l.status!=='cancelled')
    .slice().sort((a,b)=>a.start_minute-b.start_minute||a.id.localeCompare(b.id))
    .flatMap(lesson=>{
      const bookings=lesson.bookings.filter(b=>!b.removed&&b.attendance!=='cancelled'&&
        (lesson.kind==='custom'?(b.instructor_id===instructor||
          (b.instructor_id===undefined&&b.instructor_name===selected!.name)):lesson.instructor_id===instructor));
      if(!bookings.length)return [];
      const kind=t(lesson.kind==='individual'?'Indywidualna':lesson.kind==='group'?'Grupowa':'Niestandardowa').toLowerCase();
      return [`${minuteTime(lesson.start_minute)}-${minuteTime(lesson.start_minute+lesson.duration_minutes)} ${kind}`,
        ...bookings.map(b=>[b.client_name,b.horse_name].filter(Boolean).join(', '))];
    }).join('\n'):'';
  return <Modal title={t('Udostępnij plan')} onClose={onClose} busy={copying} className="share-schedule">
    <Field label={t('Instruktor')}><select className="form-input" value={instructor} disabled={copying} onChange={e=>setInstructor(e.target.value)}>
      <option value="">{t('Wybierz instruktora')}</option>
      {refs.instructors.map(i=><option key={i.id} value={i.id}>{i.name}{i.archived?' · '+t('Archiwalny'):''}</option>)}
    </select></Field>
    <Field label={t('Data')}><input className="form-input" type="date" value={date} disabled={copying} onChange={e=>setDate(e.target.value)}/></Field>
    <Field label={t('Plan zajęć')}><textarea className="form-input share-schedule-preview" readOnly rows={9} value={text}
      aria-busy={Boolean(instructor&&date&&!result&&!error)} placeholder={!instructor?t('Wybierz instruktora'):!date?t('Wybierz datę'):error?'':!ready?t('Wczytywanie…'):t('Brak lekcji w wybranym dniu.')}/></Field>
    {(error||copyError)&&<p className="v2-note" role="alert">{error||copyError}</p>}
    <button type="button" className="btn btn-primary v2-wide" disabled={!ready||!text||copying} onClick={async()=>{
      setCopying(true);setCopyError('');
      try{await navigator.clipboard.writeText(text);onClose();}
      catch{setCopyError(t('Nie udało się skopiować tekstu. Zaznacz plan i skopiuj go ręcznie.'));}
      finally{setCopying(false);}
    }}><Icon name="content_copy"/>{t('Kopiuj tekst')}</button>
  </Modal>;
}
