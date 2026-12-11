import {useEffect,useState} from 'react';
import {errorMessage,rpc} from './api';
import {Modal,type Run} from './components';
import {t} from './i18n';
import {LessonEditor} from './LessonEditor';
import type {Lesson,LessonReferences,ProposedLesson} from './types';

type Draft={lesson:ProposedLesson;proposal_revision:number|null};
export function ProposalEditor({lesson,date,refs,run,busy,onClose}:{
  lesson:Lesson|null;date:string;refs:LessonReferences;run:Run;busy:boolean;onClose:()=>void;
}){
  const [draft,setDraft]=useState<Draft|null>(null),[error,setError]=useState('');
  useEffect(()=>{
    if(!lesson)return;
    let active=true;
    void rpc<Draft>('hb_lesson_proposal_draft',{p_lesson_id:lesson.id,p_expected_revision:lesson.revision})
      .then(result=>{if(active)setDraft(result);}).catch(e=>{if(active)setError(errorMessage(e));});
    return()=>{active=false;};
  },[lesson]);
  if(lesson&&!draft)return <Modal title={t('Edytuj lekcję')} onClose={onClose}>
    {error?<p role="alert" className="v2-error">{error}</p>:<p role="status">{t('Wczytywanie…')}</p>}
  </Modal>;
  const editable=lesson&&draft?{...lesson,...draft.lesson,bookings:draft.lesson.bookings.map(b=>({
    billing_mode:'cash' as const,units:1,attendance:'unknown' as const,removed:false,review_status:'pending' as const,
    revision:1,...b,cash_amount:b.cash_amount??140,
  }))}:null;
  const propose:Run=(name,args)=>{
    const change=name==='hb_cancel_lesson'?{id:args.p_lesson_id,status:args.p_cancelled?'cancelled':'scheduled'}:args.p_lesson;
    return run('hb_submit_lesson_proposal',{p_change:change,p_expected_revision:lesson?.revision??null,
      p_expected_proposal_revision:draft?.proposal_revision??null});
  };
  return <LessonEditor proposing date={date} lesson={editable} refs={refs} run={propose} busy={busy} onClose={onClose}/>;
}
