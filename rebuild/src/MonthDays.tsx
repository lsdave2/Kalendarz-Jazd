import {lessonInstructorDetails} from './calendarInstructors';
import {today} from './dates';
import {getLocale,t,weekdays} from './i18n';
import type {Lesson,Reference} from './types';

type InstructorTag={id:string|null;name:string;color:string};
type LessonMark={lesson:Lesson;instructorIds:(string|null)[]};

function dotBackground(colors:string[]){
  if(colors.length===1)return colors[0];
  // A custom lesson can have multiple instructors and still occupies one dot.
  const sectors=colors.map((color,index)=>`${color} ${index/colors.length}turn ${(index+1)/colors.length}turn`);
  return `conic-gradient(${sectors.join(', ')})`;
}

export function MonthDays({month,days,weekday,lessons,instructors,onOpenDay}:{
  month:string;days:number;weekday:number;lessons:Lesson[];instructors:Reference[];onOpenDay:(day:string)=>void;
}){
  const currentDate=today(),tags=new Map<string|null,InstructorTag>(),byDate=new Map<string,LessonMark[]>();
  for(const lesson of lessons){
    if(lesson.status==='cancelled'||!lesson.date.startsWith(month+'-'))continue;
    const assigned=lessonInstructorDetails(lesson,instructors);
    for(const {id,name,color} of assigned){
      const previous=tags.get(id);
      tags.set(id,{id,name:name??previous?.name??t('Instruktor'),color:color??previous?.color??'var(--text-secondary)'});
    }
    if(!assigned.length)tags.set(null,{id:null,name:t('Bez instruktora'),color:'var(--accent)'});
    const marks=byDate.get(lesson.date)??[];
    marks.push({lesson,instructorIds:assigned.length?assigned.map(instructor=>instructor.id):[null]});
    byDate.set(lesson.date,marks);
  }

  // Match name-only custom assignments to a named instructor seen elsewhere in the month.
  const namedTags=new Map([...tags.values()].filter(tag=>tag.id&&!tag.id.startsWith('name:')).map(tag=>[tag.name,tag]));
  for(const [id,tag] of tags){
    const named=id?.startsWith('name:')?namedTags.get(tag.name):undefined;
    if(named)tags.set(id,named);
  }
  const orderedTags=[...new Set(tags.values())].sort((a,b)=>a.id===null?1:b.id===null?-1:a.name.localeCompare(b.name,getLocale()));
  const tagOrder=new Map(orderedTags.map((tag,index)=>[tag.id,index]));
  const rank=(id:string|null)=>tagOrder.get(tags.get(id)!.id)!;
  return <>
    <div className="calendar-grid">
      {weekdays().map(day=><div className="calendar-day-label" key={day}>{day}</div>)}
      {Array.from({length:weekday},(_,i)=><div className="calendar-day empty" key={i}/>)}
      {Array.from({length:days},(_,i)=>{
        const date=`${month}-${String(i+1).padStart(2,'0')}`;
        const marks=byDate.get(date)??[];
        for(const mark of marks)mark.instructorIds.sort((a,b)=>rank(a)-rank(b));
        marks.sort((a,b)=>rank(a.instructorIds[0])-rank(b.instructorIds[0])||a.lesson.start_minute-b.lesson.start_minute);
        const description=marks.map(mark=>mark.instructorIds.map(id=>tags.get(id)!.name).join(' + ')).join(', ');
        return <button type="button" key={date} data-date={date} aria-label={date} aria-description={description||undefined}
          className={`calendar-day${date===currentDate?' today':''}${date<currentDate?' past':''}`} onClick={()=>onOpenDay(date)}>
          <span className="calendar-day-number">{i+1}</span>
          {marks.length>0&&<span className="calendar-lesson-dots" aria-hidden="true">{marks.map(({lesson,instructorIds})=>
            <span className="calendar-lesson-dot" key={lesson.id} style={{background:dotBackground(instructorIds.map(id=>tags.get(id)!.color))}}/>
          )}</span>}
        </button>;
      })}
    </div>
    {orderedTags.length>0&&<ul className="month-instructor-legend" aria-label={t('Instruktorzy')}>{orderedTags.map(tag=>
      <li className="calendar-instructor-tag" key={tag.id??'unassigned'}>
        <span className="calendar-instructor-dot" style={{background:tag.color}} aria-hidden="true"/>{tag.name}
      </li>)}</ul>}
  </>;
}
