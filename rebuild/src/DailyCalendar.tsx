import {t} from './i18n';
import {Fragment,useEffect,useRef,useState} from 'react';
import {Icon} from './components';
import {rpc} from './api';
import {addDays,minuteTime,legacyDateParts} from './dates';
import type {Lesson,CalendarEvent,References,Setting,LessonColumnAssignment} from './types';
import {useLessonDrag,type LessonReorder} from './useLessonDrag';
import {useCalendarZoom} from './useCalendarZoom';

// Ported from src/views/CalendarView.js: retain the original geometry and markup.
const SLOT_HEIGHT=120,MIN_SCALE=.6;
function minimumTileHeight(lesson:Lesson){
  return lesson.kind==='individual'?54:38+lesson.bookings.filter(b=>!b.removed).length*18;
}
type TimedEntry={start_minute:number;duration_minutes:number;status?:string};
type CalendarEntry=(Lesson&{tileType:'lesson'})|(CalendarEvent&{tileType:'event';duration_minutes:number});
type CalendarColumn={lessons:CalendarEntry[];collapsed:boolean};
type ReorderLesson=(lesson:Lesson,column:number,peer:Lesson,peerColumn:number)=>Promise<boolean>;
type TilePlacement={offset:number;width:number;collapsed:boolean};
type LayoutPreview={source:Lesson;widths:Map<number,number[]>;placements:Map<string,TilePlacement>};
const entryKey=(entry:CalendarEntry)=>`${entry.tileType}:${entry.id}`;
const columnFlex=(collapsed:boolean)=>collapsed?'0 0 28px':'1 1 auto';
const columnClass=(collapsed:boolean)=>collapsed?'lesson-column lesson-column-collapsed':'lesson-column';
const overlaps=(a:TimedEntry,b:TimedEntry)=>a.start_minute<b.start_minute+b.duration_minutes&&b.start_minute<a.start_minute+a.duration_minutes;
function lessonColumns<T extends TimedEntry>(lessons:T[]){
  const columns:T[][]=[];
  for(const lesson of lessons){
    let column=columns.find(c=>lesson.start_minute>=c.at(-1)!.start_minute+c.at(-1)!.duration_minutes);
    if(!column){column=[];columns.push(column);}column.push(lesson);
  }
  return columns;
}
function scheduledColumns(lessons:CalendarEntry[]){
  const normal=lessonColumns(lessons);
  if(!lessons.some(l=>l.tileType==='lesson'&&l.calendar_column!=null))return normal;
  const original=new Map(normal.flatMap((entries,index)=>entries.map(entry=>[entry,index] as const)));
  const columns=normal.map(()=>[] as CalendarEntry[]),unplaced:CalendarEntry[]=[];
  const fits=(column:CalendarEntry[],lesson:CalendarEntry)=>column.every(other=>!overlaps(lesson,other));
  // Keep event columns fixed, then reserve the lesson columns selected by admins.
  for(const entry of lessons.filter(l=>l.tileType==='event'))columns[original.get(entry)!].push(entry);
  for(const lesson of lessons){
    if(lesson.tileType==='event')continue;
    const column=lesson.calendar_column==null?undefined:columns[lesson.calendar_column];
    if(column&&fits(column,lesson))column.push(lesson);
    else unplaced.push(lesson);
  }
  for(const lesson of unplaced){
    const originalColumn=columns[original.get(lesson)!];
    const column=fits(originalColumn,lesson)?originalColumn:columns.find(candidate=>fits(candidate,lesson));
    if(!column)return normal;
    column.push(lesson);
  }
  return columns.map(column=>column.sort((a,b)=>a.start_minute-b.start_minute));
}
function reorderTargets(lesson:Lesson,source:number,columns:CalendarColumn[],scheduled:CalendarEntry[]){
  return columns.flatMap(({lessons},column)=>{
    if(column===source)return [];
    const peers=lessons.filter((peer):peer is Extract<CalendarEntry,{tileType:'lesson'}>=>
      peer.tileType==='lesson'&&peer.status!=='cancelled'&&overlaps(lesson,peer));
    if(peers.length!==1)return [];
    const [peer]=peers;
    // Let the layout make room around the swapped tiles before rejecting a destination.
    const preview=scheduledColumns(scheduled.map(entry=>{
      if(entry.tileType!=='lesson')return entry;
      if(entry.id===lesson.id)return {...entry,calendar_column:column};
      return entry.id===peer.id?{...entry,calendar_column:source}:entry;
    }));
    return preview[column]?.some(entry=>entry.id===lesson.id)&&preview[source]?.some(entry=>entry.id===peer.id)
      ? [{peer,column,layout:preview}] : [];
  });
}
function measureLayout(tile:HTMLElement,source:Lesson,current:CalendarColumn[][],proposed:CalendarColumn[][],placeHeldTile:boolean):LayoutPreview|null{
  const signature=(columns:CalendarColumn[])=>JSON.stringify(columns.map(col=>[col.collapsed,col.lessons.map(entryKey)]));
  const unchanged=new Set(current.map(signature));
  const changed=proposed.filter(columns=>!unchanged.has(signature(columns)));
  if(!changed.length)return null;

  const schedule=tile.closest<HTMLElement>('.day-schedule')!;
  const clusters=Array.from(schedule.querySelectorAll<HTMLElement>(':scope > .lesson-cluster'));
  const affected=new Set(changed.flatMap(columns=>columns.flatMap(col=>col.lessons.map(entryKey))));
  const widths=new Map<number,number[]>();
  const originals=new Map<string,{tile:HTMLElement;bounds:DOMRect;collapsed:boolean}>();
  current.forEach((columns,index)=>{
    if(!columns.some(col=>col.lessons.some(entry=>affected.has(entryKey(entry)))))return;
    const columnWidths=columns.map(({lessons,collapsed},c)=>{
      const element=clusters[index].children[c] as HTMLElement,bounds=element.getBoundingClientRect();
      lessons.forEach((entry,i)=>originals.set(entryKey(entry),{tile:element.children[i] as HTMLElement,bounds,collapsed}));
      return bounds.width;
    });
    widths.set(index,columnWidths);
  });

  // Measure the actual flex widths for the proposed clusters while leaving the captured tile in place.
  const template=tile.closest<HTMLElement>('.lesson-cluster')!;
  const columnTemplate=template.firstElementChild!;
  const placements=new Map<string,TilePlacement>();
  for(const columns of changed){
    const replica=template.cloneNode(false) as HTMLElement;
    replica.setAttribute('aria-hidden','true');replica.style.visibility='hidden';
    const measured=columns.map(({lessons,collapsed})=>{
      const column=columnTemplate.cloneNode(false) as HTMLElement;
      column.className=columnClass(collapsed);column.style.flex=columnFlex(collapsed);
      for(const entry of lessons){
        const copy=originals.get(entryKey(entry))!.tile.cloneNode(true) as HTMLElement;
        copy.style.width='auto';copy.style.minWidth='100%';
        copy.style.removeProperty('translate');copy.style.removeProperty('transform');
        copy.classList.remove('dragging','long-press-ready','lesson-layout-preview');
        copy.classList.toggle('collapsed',collapsed);
        column.append(copy);
      }
      return column;
    });
    replica.append(...measured);schedule.append(replica);
    try{
      columns.forEach(({lessons,collapsed},c)=>{
        const next=measured[c].getBoundingClientRect();
        for(const entry of lessons){
          if(!placeHeldTile&&entry.tileType==='lesson'&&entry.id===source.id)continue;
          const key=entryKey(entry),before=originals.get(key)!;
          if(next.left!==before.bounds.left||next.width!==before.bounds.width||collapsed!==before.collapsed){
            placements.set(key,{offset:next.left-before.bounds.left,width:next.width,collapsed});
          }
        }
      });
    }finally{replica.remove();}
  }
  return {source,widths,placements};
}
function overlapClusters(lessons:CalendarEntry[]){
  const sorted=[...lessons].sort((a,b)=>a.start_minute-b.start_minute||b.duration_minutes-a.duration_minutes||
    (a.tileType===b.tileType?a.id.localeCompare(b.id):a.tileType==='lesson'?-1:1));
  const groups:CalendarEntry[][]=[];let end=-1;
  for(const lesson of sorted){
    if(lesson.start_minute>=end){groups.push([]);end=-1;}
    groups.at(-1)!.push(lesson);end=Math.max(end,lesson.start_minute+lesson.duration_minutes);
  }
  return groups.map(group=>{
    const scheduled=group.filter(l=>l.tileType==='event'||l.status!=='cancelled');
    return {
      start:Math.min(...group.map(l=>l.start_minute)),end:Math.max(...group.map(l=>l.start_minute+l.duration_minutes)),scheduled,
      columns:[...scheduledColumns(scheduled).map(lessons=>({lessons,collapsed:false})),
        ...lessonColumns(group.filter(l=>l.tileType==='lesson'&&l.status==='cancelled')).map(lessons=>({lessons,collapsed:group.length>1}))]
    };
  });
}
function timeMoveLayout(entries:CalendarEntry[],lesson:Lesson,minute:number,column:number,columnCount:number,grab:number){
  const moved=entries.map(entry=>entry.tileType==='lesson'&&entry.id===lesson.id
    ? {...entry,start_minute:minute,calendar_column:null} : entry);
  const proposed=overlapClusters(moved).map(group=>group.columns);
  const destination=proposed.find(columns=>columns.some(col=>col.lessons.some(entry=>entry.tileType==='lesson'&&entry.id===lesson.id)))!;
  const lanes=destination.filter(col=>!col.collapsed);
  const from=lanes.findIndex(col=>col.lessons.some(entry=>entry.tileType==='lesson'&&entry.id===lesson.id));
  // Keep the side or relative lane from the origin. In a full-width tile or a tie, use the grab point.
  const rank=columnCount>1?column/(columnCount-1):grab;
  const ideal=rank*(lanes.length-1);
  const grabLane=grab*lanes.length-.5;
  const candidates=lanes.map((_,i)=>i).sort((a,b)=>Math.abs(a-ideal)-Math.abs(b-ideal)||Math.abs(a-grabLane)-Math.abs(b-grabLane));
  for(const to of candidates){
    if(to===from)return {proposed,assignments:undefined};
    const reordered=[...lanes];
    reordered.splice(from,1);reordered.splice(to,0,lanes[from]);
    if(reordered.some((col,i)=>col!==lanes[i]&&col.lessons.some(entry=>entry.tileType==='event')))continue;
    const assignments=reordered.flatMap(({lessons},calendar_column)=>lessons.flatMap(entry=>entry.tileType==='lesson'
      ? [{id:entry.id,revision:entry.revision,calendar_column}] : []));
    return {proposed:proposed.map(group=>group===destination?[...reordered,...destination.slice(lanes.length)]:group),assignments};
  }
  return {proposed,assignments:undefined};
}
function warsawNow(now:Date){
  const parts=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Warsaw',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const part=(key:string)=>parts.find(p=>p.type===key)!.value;
  return {date:`${part('year')}-${part('month')}-${part('day')}`,minutes:Number(part('hour'))*60+Number(part('minute')),seconds:Number(part('second'))};
}
function displayName(lesson:Lesson){
  return lesson.kind==='group'?t("Grupowa"):lesson.kind==='custom'?t("Niestandardowa"):lesson.title||lesson.bookings.find(b=>!b.removed)?.client_name||'';
}
function assignedInstructors(lesson:Lesson){
  const ids=lesson.kind==='custom'?lesson.bookings.filter(b=>!b.removed).map(b=>b.instructor_id):[lesson.instructor_id];
  return [...new Set(ids.filter((id):id is string=>Boolean(id)))];
}
function LessonTile({lesson,date,slotHeight,startHour,endHour,previousEnd,collapsed,now,refs,admin,canEdit,busy,dimmed,placement,onEdit,onMove,onTimePreview,reorder,onDragActive}:{
  lesson:Lesson;date:string;slotHeight:number;previousEnd:number;collapsed:boolean;now:ReturnType<typeof warsawNow>;
  refs:References;admin:boolean;canEdit:boolean;busy:boolean;dimmed:boolean;placement?:TilePlacement;onEdit:(lesson:Lesson)=>void;
  startHour:number;endHour:number;onMove:(lesson:Lesson,startMinute:number)=>Promise<boolean>;onDragActive:(active:boolean)=>void;
  onTimePreview:(startMinute:number|null,tile:HTMLElement,grabX:number)=>void;
  reorder:LessonReorder;
}){
  const drag=useLessonDrag({lesson,admin:canEdit,busy,slotHeight,startHour,endHour,onMove,onTimePreview,reorder,onDragActive});
  const movingTime=drag.preview!==null,dragging=movingTime||drag.horizontalPreview!==null;
  const verticalOffset=drag.preview===null?0:(drag.preview-lesson.start_minute)/60*slotHeight;
  const translate=dragging?`${drag.horizontalPreview??0}px ${verticalOffset}px`:
    placement?`${placement.offset}px`:undefined;
  const compact=placement?.collapsed??collapsed;
  const participants=lesson.bookings.filter(b=>!b.removed),first=participants[0];
  const client=refs.clients.find(c=>c.id===first?.client_id),cancelled=lesson.status==='cancelled';
  const custom=lesson.kind==='custom',group=lesson.kind==='group';
  let instructorColor=lesson.instructor_color;
  if(custom){
    const instructors=assignedInstructors(lesson),[id]=instructors;
    instructorColor=instructors.length===1
      ? refs.instructors.find(i=>i.id===id)?.color??participants.find(b=>b.instructor_id===id)?.instructor_color??undefined
      : undefined;
  }
  const color=cancelled?undefined:instructorColor;
  const past=date<now.date||(date===now.date&&(lesson.start_minute+lesson.duration_minutes)*60<now.minutes*60+now.seconds);
  const title=displayName(lesson);
  const creditColor=(balance:number,archived:boolean)=>cancelled||archived||balance===0?'var(--text-muted)':balance>0?'var(--green)':'var(--red)';
  return <div ref={drag.element} role={canEdit?'button':undefined} tabIndex={canEdit?0:undefined} aria-disabled={canEdit?busy||drag.saving:undefined}
    aria-label={t("Edytuj lekcję {0} o {1}",lesson.title||first?.client_name||title,minuteTime(lesson.start_minute))}
    data-date={date} data-lesson-id={lesson.id} data-end-minute={lesson.start_minute+lesson.duration_minutes} title={title}
    className={`lesson-tile ${cancelled||(!group&&!custom&&client?.archived)?'status-inactive':'status-neutral'} ${group||custom?'group-session':''} ${past?'past':''} ${cancelled?'cancelled':''} ${compact?'collapsed':''} ${dimmed?'instructor-filtered-out':''} ${dragging?'dragging':''} ${movingTime?'lesson-time-dragging':''} ${drag.ready?'long-press-ready':''} ${placement?'lesson-layout-preview':''}`.trim()}
    style={{marginTop:(lesson.start_minute-previousEnd)/60*slotHeight,height:lesson.duration_minutes/60*slotHeight,
      borderColor:color?`${color}66`:undefined,backgroundImage:color?`linear-gradient(135deg, ${color}26, ${color}0c)`:undefined,
      position:'relative',width:placement?.width??(movingTime?'100%':'auto'),minWidth:placement||movingTime?0:'100%',translate,
      left:movingTime?placement?.offset??0:undefined,
      flexShrink:0,opacity:dragging||drag.ready?1:dimmed?.35:cancelled?.6:undefined,textDecoration:cancelled?'line-through':undefined,
      transform:dragging?'scale(1.03)':undefined,
      zIndex:dragging?1000:undefined,transition:drag.horizontalPreview!==null?'none':undefined}}
    onContextMenu={e=>{if(drag.ready||dragging||navigator.maxTouchPoints>0)e.preventDefault();}}
    onClick={e=>{if(e.detail>0&&drag.consumeClick()){e.preventDefault();return;}if(canEdit&&!busy&&!drag.saving)onEdit(lesson);}}
    onKeyDown={e=>{if(canEdit&&!busy&&!drag.saving&&(e.key==='Enter'||e.key===' ')){e.preventDefault();onEdit(lesson);}}}>
    <div className="tile-title">{color&&<span className="tile-group-dot" style={{background:color}}/>}
      <span className="tile-title-text">{compact?title.trim().charAt(0).toUpperCase():title}</span></div>
    <div className="tile-meta">{group||custom?<div className="tile-participants">{participants.map(b=>{
      const account=refs.clients.find(c=>c.id===b.client_id),instructor=refs.instructors.find(i=>i.id===b.instructor_id);
      return <div className="tile-participant" key={b.id}>
        <span className="tile-participant-name">{b.client_name||account?.name}</span>
        {b.horse_name&&<span className="tile-participant-horse"><Icon name="horse"/>{b.horse_name}</span>}
        {custom&&b.instructor_name&&<span className="tile-participant-package" style={{color:instructor?.color??b.instructor_color??undefined,paddingLeft:4}}><Icon name="person"/>{b.instructor_name}</span>}
        {admin&&account&&b.billing_mode==='package'&&!custom&&<span className="tile-participant-package" style={{color:creditColor(account.account.balance,account.archived)}}>[{account.account.balance}]</span>}
      </div>;
    })}</div>:<>{first?.horse_name&&<span className="tile-crew"><span className="tile-horse"><Icon name="horse"/>{first.horse_name}</span></span>}
      {admin&&client&&!client.archived&&first?.billing_mode==='package'&&<span style={{color:creditColor(client.account.balance,client.archived)}}>{t("Karnet: [")}{client.account.balance}]</span>}</>}
    </div>
  </div>;
}

function EventTile({event,slotHeight,startHour,endHour,previousEnd,admin,busy,placement,onEdit,onMove,onDragActive}:{
  event:CalendarEvent;slotHeight:number;startHour:number;endHour:number;previousEnd:number;admin:boolean;busy:boolean;
  placement?:TilePlacement;
  onEdit:(event:CalendarEvent)=>void;onMove:(event:CalendarEvent,startMinute:number)=>Promise<boolean>;onDragActive:(active:boolean)=>void;
}){
  const duration=event.end_minute-event.start_minute;
  const drag=useLessonDrag({lesson:{...event,duration_minutes:duration},admin,busy,slotHeight,startHour,endHour,fitWithinSchedule:true,onMove,onDragActive});
  return <div ref={drag.element} role={admin?'button':undefined} tabIndex={admin?0:undefined} aria-disabled={admin?busy||drag.saving:undefined}
    aria-label={t("Edytuj wydarzenie {0} o {1}",event.description,minuteTime(event.start_minute))} title={event.description}
    data-date={event.date} data-end-minute={event.end_minute}
    className={`lesson-tile calendar-event-tile ${drag.preview!==null?'dragging':''} ${drag.ready?'long-press-ready':''} ${placement?'lesson-layout-preview':''}`.trim()}
    style={{marginTop:(event.start_minute-previousEnd)/60*slotHeight,height:duration/60*slotHeight,position:'relative',
      width:placement?.width??'auto',minWidth:placement?0:'100%',translate:placement?`${placement.offset}px`:undefined,flexShrink:0,
      transform:drag.preview!==null?`translateY(${(drag.preview-event.start_minute)/60*slotHeight}px) scale(1.03)`:undefined,
      zIndex:drag.preview!==null?1000:undefined,transition:drag.preview!==null?'none':undefined}}
    onContextMenu={e=>{if(drag.ready||drag.preview!==null||navigator.maxTouchPoints>0)e.preventDefault();}}
    onClick={e=>{if(e.detail>0&&drag.consumeClick()){e.preventDefault();return;}if(admin&&!busy&&!drag.saving)onEdit(event);}}
    onKeyDown={e=>{if(admin&&!busy&&!drag.saving&&(e.key==='Enter'||e.key===' ')){e.preventDefault();onEdit(event);}}}>
    <div className="calendar-event-heading"><Icon name="event"/><span>{t("Wydarzenie")}</span><span className="calendar-event-time">{minuteTime(event.start_minute)}–{minuteTime(event.end_minute)}</span></div>
    <div className="calendar-event-description">{event.description}</div>
  </div>;
}

export function DailyCalendar({date,lessons,events,settings,refs,admin,canEditLessons,busy,reviewRevision,onEdit,onMove,onReorder,onEditEvent,onMoveEvent,onMonth,onNavigate,onReview,proposalButton}:{
  date:string;lessons:Lesson[];settings:Setting[];refs:References;admin:boolean;canEditLessons:boolean;busy:boolean;onEdit:(lesson:Lesson)=>void;
  events:CalendarEvent[];onEditEvent:(event:CalendarEvent)=>void;onMoveEvent:(event:CalendarEvent,startMinute:number)=>Promise<boolean>;
  reviewRevision:number;onMonth:()=>void;onNavigate:(date:string)=>void;onReview:()=>void;proposalButton:React.ReactNode;
  onMove:(lesson:Lesson,startMinute:number,assignments?:LessonColumnAssignment[])=>Promise<boolean>;onReorder:ReorderLesson;
}){
  const [viewport,setViewport]=useState(()=>document.documentElement.clientHeight||window.innerHeight);
  const [focus,setFocus]=useState<{date:string;instructorId:string|null}>({date,instructorId:null});
  const [reviewState,setReviewState]=useState<{date:string;count:number|null;error:boolean}>({date,count:null,error:false});
  const [now,setNow]=useState(()=>warsawNow(new Date()));
  const swipe=useRef<{id:number;x:number;y:number;date:string}|null>(null),suppressClick=useRef(false);
  const tileDrag=useRef(false);
  const onDragActive=(active:boolean)=>{tileDrag.current=active;if(active)swipe.current=null;};
  const [layoutPreview,setLayoutPreview]=useState<LayoutPreview|null>(null);
  const timeOrder=useRef<{id:string;minute:number;assignments?:LessonColumnAssignment[]}|null>(null);
  const clearLayoutPreview=(lesson:Lesson)=>{
    if(timeOrder.current?.id===lesson.id)timeOrder.current=null;
    setLayoutPreview(current=>current?.source.id===lesson.id?null:current);
  };
  useEffect(()=>{
    if(!admin)return;
    let active=true,sequence=0;
    setReviewState({date,count:null,error:false});
    const update=()=>{
      const request=++sequence;
      void rpc<number>('hb_review_count',{p_through:date}).then(count=>{
        if(active&&request===sequence)setReviewState({date,count,error:false});
      }).catch(()=>{if(active&&request===sequence)setReviewState({date,count:null,error:true});});
    };
    update();const interval=window.setInterval(update,30000);
    return()=>{active=false;window.clearInterval(interval);};
  },[date,admin,reviewRevision]);
  useEffect(()=>{
    const resize=()=>setViewport(document.documentElement.clientHeight||window.innerHeight);
    const tick=()=>setNow(warsawNow(new Date()));
    window.addEventListener('resize',resize);window.addEventListener('focus',tick);
    const interval=window.setInterval(tick,30000);
    return()=>{window.removeEventListener('resize',resize);window.removeEventListener('focus',tick);window.clearInterval(interval);};
  },[]);
  const hours=settings.find(s=>s.key==='schedule_hours')?.value??{start:8,end:21};
  const startHour=hours.start,endHour=hours.end;
  const visible=lessons.filter(l=>l.start_minute>=startHour*60&&l.start_minute<endHour*60);
  const visibleEvents=events.filter(e=>e.start_minute>=startHour*60&&e.start_minute<endHour*60);
  const entries:CalendarEntry[]=[...visible.map(l=>({...l,tileType:'lesson' as const})),...visibleEvents.map(e=>({...e,tileType:'event' as const,duration_minutes:e.end_minute-e.start_minute}))];
  const navHeight=Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav-h'))||60;
  const fit=viewport>0?Math.max(MIN_SCALE,(viewport-navHeight-24)/(Math.max(1,endHour-startHour)*SLOT_HEIGHT)):MIN_SCALE;
  const baseHeight=SLOT_HEIGHT*Math.max(fit,...visible.map(l=>minimumTileHeight(l)/(l.duration_minutes/60*SLOT_HEIGHT)),...visibleEvents.map(e=>48/((e.end_minute-e.start_minute)/60*SLOT_HEIGHT)));
  const {schedule,slotHeight}=useCalendarZoom(baseHeight,()=>{swipe.current=null;suppressClick.current=true;});
  const parts=legacyDateParts(date),clusters=overlapClusters(entries);
  const columns=clusters.map(cluster=>cluster.columns);
  const preview=layoutPreview&&visible.some(lesson=>lesson.id===layoutPreview.source.id&&lesson.revision===layoutPreview.source.revision)?layoutPreview:null;
  const instructorMap=new Map<string,{id:string;name:string;color?:string|null}>();
  for(const lesson of visible)for(const id of assignedInstructors(lesson)){
    const reference=refs.instructors.find(i=>i.id===id),booking=lesson.bookings.find(b=>!b.removed&&b.instructor_id===id);
    const name=reference?.name??(lesson.kind==='custom'?booking?.instructor_name:lesson.instructor_name);
    const color=reference?.color??(lesson.kind==='custom'?booking?.instructor_color:lesson.instructor_color);
    if(name)instructorMap.set(id,{id,name,color});
  }
  const instructors=[...instructorMap.values()];
  const selectedInstructor=focus.date===date&&focus.instructorId&&instructorMap.has(focus.instructorId)?focus.instructorId:null;
  const reviewCount=reviewState.date===date?reviewState.count:null;
  const reviewError=reviewState.date===date&&reviewState.error;
  const reviewPending=reviewCount!==null&&reviewCount>0;
  const reviewDescription=reviewError?t("Nie udało się sprawdzić stanu przeglądu. Otwórz, aby spróbować ponownie."):reviewCount===null?t("Sprawdzanie oczekujących decyzji…"):
    reviewPending?t("Do {0}: {1} oczekujących decyzji, także z wcześniejszych dni.",date,reviewCount):t("Brak kredytów do przeglądu.");
  return <div className="daily-calendar"
    onPointerDown={e=>{
      suppressClick.current=false;swipe.current=null;
      if(!e.isPrimary){swipe.current=null;return;}
      if(e.button!==0||busy||tileDrag.current||(e.target as HTMLElement).closest('button,input,select,textarea,a'))return;
      swipe.current={id:e.pointerId,x:e.clientX,y:e.clientY,date};
    }}
    onPointerMove={e=>{
      const current=swipe.current;if(tileDrag.current||!current||current.id!==e.pointerId)return;
      const dx=Math.abs(e.clientX-current.x),dy=Math.abs(e.clientY-current.y);
      if(dx>10&&dx>dy){
        // Capture only a deliberate horizontal drag, so ordinary tile taps still edit.
        suppressClick.current=true;e.currentTarget.setPointerCapture(e.pointerId);
      }
    }}
    onPointerUp={e=>{
      const current=swipe.current;if(tileDrag.current||!current||current.id!==e.pointerId)return;
      swipe.current=null;
      const dx=current.x-e.clientX,dy=Math.abs(current.y-e.clientY);
      if(current.date===date&&!busy&&Math.abs(dx)>50&&dy<50){suppressClick.current=true;onNavigate(addDays(date,dx>0?1:-1));}
    }}
    onPointerCancel={()=>{swipe.current=null;}}
    onLostPointerCapture={e=>{if(e.target===e.currentTarget)swipe.current=null;}}
    onClickCapture={e=>{if(suppressClick.current&&e.detail>0){e.preventDefault();e.stopPropagation();suppressClick.current=false;}}}>
    <div className="day-header"><div className="day-header-main">
      <button className="back-btn" aria-label={t("Widok miesiąca")} onClick={onMonth}><Icon name="arrow_back"/></button>
      <div className="day-header-text"><h2>{parts.date}</h2><span className="day-subtitle">{parts.weekday}</span></div>
    </div>
      <div className="day-review-actions">{admin&&<button type="button" className={`credit-review-icon ${reviewPending?'has-pending':''} ${reviewError?'review-unavailable':''}`.trim()}
        aria-label={t("Przejrzyj kredyty")} aria-description={reviewDescription} title={reviewDescription}
        aria-busy={reviewCount===null&&!reviewError} disabled={busy} onClick={onReview}>
        <Icon name={reviewError?'sync_problem':reviewCount===null?'hourglass_empty':reviewPending?'checklist':'fact_check'}/>
        {reviewPending&&<span className="credit-review-count" aria-hidden="true">{reviewCount>99?'99+':reviewCount}</span>}
      </button>}{proposalButton}</div>
    </div>
    <div ref={schedule} className="day-schedule" id="day-schedule" style={{minHeight:(endHour-startHour)*slotHeight}}>
      {Array.from({length:endHour-startHour},(_,i)=>{
        const h=startHour+i,top=i*slotHeight;
        return <Fragment key={h}><div className="hour-row"><div className="hour-content"/></div>
          <div className="hour-label" style={{top}}>{minuteTime(h*60)}</div><div className="hour-line" style={{top}}/>
          <div className="hour-label" style={{top:top+slotHeight/2}}>{minuteTime(h*60+30)}</div><div className="hour-line half-hour" style={{top:top+slotHeight/2}}/>
          {[.25,.75].map(offset=><div className="quarter-line" key={offset} style={{top:top+slotHeight*offset}}/>)}</Fragment>;
      })}
      <div className="hour-line terminal-line" style={{top:(endHour-startHour)*slotHeight}}/>
      <div className="hour-label terminal-label" style={{top:(endHour-startHour)*slotHeight}}>{minuteTime(endHour*60)}</div>
      {clusters.map((cluster,index)=>{
        const widths=preview?.widths.get(index);
        return <div key={index} className="lesson-cluster" style={{position:'absolute',top:(cluster.start/60-startHour)*slotHeight,height:(cluster.end-cluster.start)/60*slotHeight,left:48,right:8,display:'flex',gap:2}}>
        {cluster.columns.map((col,c)=><div key={c} className={columnClass(col.collapsed)} style={{flex:widths?`0 0 ${widths[c]}px`:columnFlex(col.collapsed),minWidth:0,position:'relative',height:'100%'}}>
          {col.lessons.map((lesson,i)=>{
            const previous=col.lessons[i-1],previousEnd=previous?previous.start_minute+previous.duration_minutes:cluster.start;
            const placement=preview?.placements.get(entryKey(lesson));
            if(lesson.tileType==='event')return <EventTile key={lesson.id} event={lesson} slotHeight={slotHeight} startHour={startHour} endHour={endHour} previousEnd={previousEnd}
              admin={admin} busy={busy} placement={placement} onEdit={onEditEvent} onMove={onMoveEvent} onDragActive={onDragActive}/>;
            const targets=admin&&lesson.status!=='cancelled'?reorderTargets(lesson,c,cluster.columns,cluster.scheduled):[];
            return <LessonTile key={lesson.id} lesson={lesson} date={date} slotHeight={slotHeight} startHour={startHour} endHour={endHour} previousEnd={previousEnd}
              collapsed={col.collapsed} now={now} refs={refs} admin={admin} canEdit={canEditLessons} busy={busy} placement={placement}
              onTimePreview={(minute,tile,grabX)=>{
                if(minute===null){clearLayoutPreview(lesson);return;}
                const count=cluster.columns.filter(col=>!col.collapsed).length;
                const clusterElement=tile.closest('.lesson-cluster')!;
                const left=clusterElement.getBoundingClientRect().left,right=clusterElement.children[count-1].getBoundingClientRect().right;
                const grab=Math.max(0,Math.min(1,(grabX-left)/(right-left)));
                const {proposed,assignments}=timeMoveLayout(entries,lesson,minute,c,count,grab);
                timeOrder.current={id:lesson.id,minute,assignments};
                setLayoutPreview(measureLayout(tile,lesson,columns,proposed,true));
              }}
              reorder={{targets:targets.map(target=>target.peer.id),onPreview:(id,tile)=>{
                const target=targets.find(candidate=>candidate.peer.id===id);
                if(!target){clearLayoutPreview(lesson);return;}
                const changed=cluster.columns.map((column,i)=>({...column,lessons:target.layout[i]??column.lessons}));
                const proposed=columns.map((group,i)=>i===index?changed:group);
                setLayoutPreview(measureLayout(tile,lesson,columns,proposed,false));
              },onDrop:async id=>{
                try{
                  const target=targets.find(candidate=>candidate.peer.id===id);
                  return target?await onReorder(lesson,target.column,target.peer,c):false;
                }finally{clearLayoutPreview(lesson);}
              }}}
              dimmed={Boolean(selectedInstructor&&!assignedInstructors(lesson).includes(selectedInstructor))}
              onEdit={onEdit} onMove={async (moving,minute)=>{
                const order=timeOrder.current;
                try{return await onMove(moving,minute,order?.id===moving.id&&order.minute===minute?order.assignments:undefined);}
                finally{clearLayoutPreview(lesson);}
              }} onDragActive={onDragActive}/>;
          })}</div>)}
      </div>;
      })}
      {date===now.date&&now.minutes>=startHour*60&&now.minutes<endHour*60&&<div className="time-indicator" aria-label={t("Aktualny czas")} style={{top:(now.minutes/60-startHour)*slotHeight}}><div className="time-indicator-dot"/></div>}
    </div>
    {instructors.length>0&&<div className="calendar-instructor-legend" aria-label={t("Filtr instruktorów")}>{instructors.map(i=><button type="button" key={i.id}
      className={`calendar-instructor-tag ${selectedInstructor&&selectedInstructor!==i.id?'instructor-filtered-out':''}`.trim()}
      aria-pressed={selectedInstructor===i.id} onClick={()=>setFocus({date,instructorId:selectedInstructor===i.id?null:i.id})}>
      <span className="calendar-instructor-dot" style={i.color?{background:i.color}:undefined}/>{i.name}</button>)}</div>}
  </div>;
}
