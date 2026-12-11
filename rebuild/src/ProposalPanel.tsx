import {useEffect,useState} from 'react';
import {errorMessage,rpc} from './api';
import {Empty,Icon,Modal,type Run} from './components';
import {legacyDateParts,minuteTime} from './dates';
import {getLocale,t} from './i18n';
import type {LessonProposal,LessonReferences,ProposedBooking,ProposedLesson} from './types';

export function ProposalButton({count,busy,onClick}:{count:number;busy:boolean;onClick:()=>void}){
  return <button type="button" className={`credit-review-icon proposal-review-icon ${count?'has-pending':''}`.trim()}
    aria-label={t('Zmiany do przeglądu')} title={t('Zmiany do przeglądu')}
    aria-description={t('Oczekujące propozycje: {0}',count)} disabled={busy} onClick={onClick}>
    <Icon name="pending_actions"/>
    {count>0&&<span className="credit-review-count" aria-hidden="true">{count>99?'99+':count}</span>}
  </button>;
}

function kindName(kind:ProposedLesson['kind']){
  return kind==='individual'?t('Lekcja indywidualna'):kind==='group'?t('Lekcja grupowa'):t('Lekcja niestandardowa');
}
function proposalDate(date:string){
  return `${legacyDateParts(date).weekday}, ${date}`;
}
type Change={label:string;before?:string;after?:string};
function showChanges(before:ProposedLesson|null,after:ProposedLesson,refs:LessonReferences):Change[]{
  const changes:Change[]=[];
  const reference=(rows:LessonReferences['horses'],id:string|null)=>id?rows.find(row=>row.id===id)?.name??id:'';
  const add=(label:string,oldValue:string|undefined,newValue:string|undefined)=>{
    if((oldValue??'')!==(newValue??''))changes.push({label,before:oldValue,after:newValue});
  };
  add(t('Data'),before?proposalDate(before.date):undefined,proposalDate(after.date));
  add(t('Czas rozpoczęcia'),before?minuteTime(before.start_minute):undefined,minuteTime(after.start_minute));
  add(t('Czas trwania'),before?`${before.duration_minutes} min`:undefined,`${after.duration_minutes} min`);
  add(t('Rodzaj wpisu'),before?kindName(before.kind):undefined,kindName(after.kind));
  add(t('Nazwa'),before?.title,after.title);
  add(t('Instruktor'),before?reference(refs.instructors,before.instructor_id):undefined,reference(refs.instructors,after.instructor_id));
  const status=(lesson:ProposedLesson)=>lesson.status==='cancelled'?t('Odwołana'):t('Zaplanowana');
  add(t('Status lekcji'),before?status(before):undefined,status(after));
  add(t('Opis'),before?.notes,after.notes);

  const price=(participant:ProposedBooking)=>participant.cash_amount===undefined?'':new Intl.NumberFormat(getLocale(),{style:'currency',currency:'PLN'}).format(participant.cash_amount);
  const details=(participant:ProposedBooking)=>[participant.client_name,reference(refs.horses,participant.horse_id),
    reference(refs.instructors,participant.instructor_id),price(participant)].filter(Boolean).join(' · ');
  const prior=new Map(before?.bookings.map(participant=>[participant.id,participant]));
  for(const participant of after.bookings){
    const old=prior.get(participant.id);
    if(!old){add(t('Dodany uczestnik'),undefined,details(participant));continue;}
    prior.delete(participant.id);
    const name=participant.client_name??old.client_name??t('Klient');
    add(t('Imię klienta'),old.client_name,participant.client_name);
    add(t('Koń · {0}',name),reference(refs.horses,old.horse_id),reference(refs.horses,participant.horse_id));
    add(t('Instruktor · {0}',name),reference(refs.instructors,old.instructor_id),reference(refs.instructors,participant.instructor_id));
    add(t('Cena · {0}',name),price(old),price(participant));
  }
  for(const old of prior.values())add(t('Usunięty uczestnik'),details(old),undefined);
  return changes;
}

export function ProposalPanel({admin,refs,busy,run,onClose,revision}:{
  admin:boolean;refs:LessonReferences;busy:boolean;run:Run;onClose:()=>void;revision:number;
}){
  const [items,setItems]=useState<LessonProposal[]>([]),[loading,setLoading]=useState(true);
  const [error,setError]=useState(''),[retry,setRetry]=useState(0);
  useEffect(()=>{
    let active=true;
    setLoading(true);setError('');
    void rpc<LessonProposal[]>('hb_lesson_proposals').then(rows=>{if(active)setItems(rows);})
      .catch(e=>{if(active)setError(errorMessage(e));}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[revision,retry]);
  async function decide(proposal:LessonProposal,accept:boolean){
    if(await run('hb_decide_lesson_proposal',{p_proposal_id:proposal.id,p_expected_revision:proposal.revision,p_accept:accept})){
      setItems(rows=>rows.filter(row=>row.id!==proposal.id));
    }
    setRetry(x=>x+1);
  }
  return <Modal title={t('Zmiany do przeglądu')} onClose={onClose} busy={busy}>
    {error?<div className="v2-error" role="alert">{error}<button className="btn btn-secondary btn-sm" onClick={()=>setRetry(x=>x+1)}>{t('Odśwież')}</button></div>:
      loading&&items.length===0?<Empty>{t('Wczytywanie…')}</Empty>:items.length===0?<Empty>{t('Brak oczekujących zmian w kalendarzu.')}</Empty>:
      <fieldset disabled={busy||loading}>{items.map(proposal=>{
        const {before,after}=proposal;
        const name=after.title||after.bookings.map(b=>b.client_name).filter(Boolean).join(', ')||t('Lekcja');
        return <article className="v2-review lesson-proposal" key={proposal.id}>
          <strong>{name}</strong>
          <p>{before?t('Zmiana lekcji'):t('Nowa jazda')} · {proposalDate(after.date)} · {minuteTime(after.start_minute)}</p>
          <p className="v2-note">{t('Zgłosili: {0}',proposal.submitters.join(', '))}</p>
          {proposal.stale&&<p className="v2-error">{t('Lekcja zmieniła się od zgłoszenia. Odrzuć propozycję i zgłoś zmianę ponownie.')}</p>}
          <ul className="lesson-proposal-changes">{showChanges(before,after,refs).map(({label,before:old,after:next},index)=>
            <li key={index}><strong>{label}</strong> {before
              ? <><del>{old||'—'}</del> <span aria-hidden="true">→</span> <ins>{next||'—'}</ins></>
              : <span>{next}</span>}</li>)}</ul>
          {admin&&<div className="review-choices">
            <button type="button" className="btn btn-primary btn-sm" disabled={proposal.stale} onClick={()=>void decide(proposal,true)}>{t('Akceptuj')}</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={()=>void decide(proposal,false)}>{t('Odrzuć')}</button>
          </div>}
        </article>;
      })}</fieldset>}
  </Modal>;
}
