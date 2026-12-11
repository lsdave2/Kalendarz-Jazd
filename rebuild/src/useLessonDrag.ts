import {useEffect,useRef,useState} from 'react';
type TimedItem={id:string;date:string;start_minute:number;duration_minutes:number;revision:number;status?:string};
type DragAxis='time'|'order';
export type LessonReorder={targets:string[];onPreview:(targetId:string|null,tile:HTMLElement)=>void;onDrop:(targetId:string)=>Promise<boolean>};
type Options<T extends TimedItem>={lesson:T;admin:boolean;busy:boolean;slotHeight:number;startHour:number;endHour:number;fitWithinSchedule?:boolean;
  onMove:(lesson:T,startMinute:number)=>Promise<boolean>;onTimePreview?:(startMinute:number|null,tile:HTMLElement,grabX:number)=>void;
  onDragActive:(active:boolean)=>void;reorder?:LessonReorder};
type Gesture<T extends TimedItem>={lesson:T;pointerId:number;touch:boolean;x:number;y:number;slotHeight:number;min:number;max:number;
  ready:boolean;held:boolean;axis:DragAxis|null;minute:number;lastY:number;schedule:HTMLElement;scheduleTop:number;
  targets:{id:string|null;offset:number}[];targetId:string|null};

export function useLessonDrag<T extends TimedItem>(options:Options<T>){
  const element=useRef<HTMLDivElement>(null),latest=useRef(options);latest.current=options;
  const gesture=useRef<Gesture<T>|null>(null),hold=useRef<number|undefined>(undefined),suppressClick=useRef(false);
  const [preview,setPreview]=useState<number|null>(null),[ready,setReady]=useState(false),[saving,setSaving]=useState(false);
  const [horizontalPreview,setHorizontalPreview]=useState<number|null>(null);
  const cancelRef=useRef(()=>{});
  useEffect(()=>{
    const node=element.current!;let mounted=true;
    let scrollFrame:number|undefined,lastFrame=0;
    const stopScroll=()=>{if(scrollFrame!==undefined)cancelAnimationFrame(scrollFrame);scrollFrame=undefined;lastFrame=0;};
    const updatePreview=(g:Gesture<T>)=>{
      // Include scroll movement so a stationary pointer keeps its grip on the tile.
      const dy=g.lastY-g.y+g.scheduleTop-g.schedule.getBoundingClientRect().top;
      const offset=Math.round((dy*60/g.slotHeight)/15)*15;
      const minute=Math.max(g.min,Math.min(g.max,Math.round((g.lesson.start_minute+offset)/15)*15));
      if(minute!==g.minute){
        g.minute=minute;
        latest.current.onTimePreview?.(minute===g.lesson.start_minute?null:minute,node,g.x);
      }
      setPreview(g.minute);
    };
    const autoScroll=(time:number)=>{
      const g=gesture.current;if(g?.axis!=='time'){stopScroll();return;}
      const elapsed=lastFrame?Math.min(time-lastFrame,40):0;lastFrame=time;
      const viewport=window.visualViewport;
      const top=viewport?.offsetTop??0;
      const bottom=Math.min(top+(viewport?.height??window.innerHeight),document.querySelector('.bottom-nav')?.getBoundingClientRect().top??window.innerHeight);
      const edge=Math.min(72,(bottom-top)/4);
      const proximity=g.lastY<top+edge?-Math.min(1,(top+edge-g.lastY)/edge):
        g.lastY>bottom-edge?Math.min(1,(g.lastY-bottom+edge)/edge):0;
      const scroller=document.scrollingElement;
      if(scroller&&proximity){
        const bounds=g.schedule.getBoundingClientRect();
        const limit=proximity<0?0:
          Math.min(scroller.scrollHeight-scroller.clientHeight,scroller.scrollTop+bounds.bottom-bottom);
        const next=scroller.scrollTop+proximity*480*elapsed/1000;
        scroller.scrollTo({top:proximity<0?Math.max(limit,next):Math.max(scroller.scrollTop,Math.min(limit,next)),behavior:'instant'});
      }
      updatePreview(g);
      scrollFrame=requestAnimationFrame(autoScroll);
    };
    const clearHold=()=>{window.clearTimeout(hold.current);hold.current=undefined;};
    const clearLayoutPreview=(g:Gesture<T>|null)=>{
      if(g?.targetId)latest.current.reorder?.onPreview(null,node);
      if(g?.axis==='time'&&g.minute!==g.lesson.start_minute)latest.current.onTimePreview?.(null,node,g.x);
    };
    const cancel=()=>{
      const g=gesture.current;
      clearHold();stopScroll();gesture.current=null;
      clearLayoutPreview(g);
      if(g&&(g.held||g.axis))latest.current.onDragActive(false);
      setReady(false);setPreview(null);setHorizontalPreview(null);
    };
    cancelRef.current=cancel;
    const start=(id:number,x:number,y:number,touch:boolean)=>{
      const o=latest.current;
      if(!o.admin||o.busy||o.lesson.status==='cancelled')return;
      cancel();suppressClick.current=false;
      const schedule=node.closest<HTMLElement>('.day-schedule')!;
      const targets:Gesture<T>['targets']=[{id:null,offset:0}];
      if(o.reorder?.targets.length){
        const bounds=node.getBoundingClientRect(),center=bounds.left+bounds.width/2;
        for(const candidate of node.closest('.lesson-cluster')!.querySelectorAll<HTMLElement>('[data-lesson-id]')){
          const id=candidate.dataset.lessonId!;
          if(!o.reorder.targets.includes(id))continue;
          const rect=candidate.getBoundingClientRect();targets.push({id,offset:rect.left+rect.width/2-center});
        }
        targets.sort((a,b)=>a.offset-b.offset);
      }
      const g:Gesture<T>={lesson:o.lesson,pointerId:id,touch,x,y,lastY:y,schedule,scheduleTop:schedule.getBoundingClientRect().top,slotHeight:o.slotHeight,min:o.startHour*60,
        max:Math.min(o.fitWithinSchedule?Math.max(o.startHour*60,Math.floor((o.endHour*60-o.lesson.duration_minutes)/15)*15):(o.endHour-1)*60,Math.floor((1440-o.lesson.duration_minutes)/15)*15),
        ready:!touch,held:false,axis:null,minute:o.lesson.start_minute,targets,targetId:null};
      gesture.current=g;
      if(touch||o.reorder)hold.current=window.setTimeout(()=>{
        if(gesture.current!==g||latest.current.busy)return;
        g.ready=true;g.held=true;suppressClick.current=true;setReady(true);latest.current.onDragActive(true);
        if(touch)navigator.vibrate?.(50);
        else node.setPointerCapture(id);
      },500);
    };
    const move=(x:number,y:number,event:Event)=>{
      const g=gesture.current;if(!g)return;
      g.lastY=y;
      const dx=x-g.x,dy=y-g.y;
      if(!g.ready){if(Math.max(Math.abs(dx),Math.abs(dy))>10)cancel();return;}
      const previousAxis=g.axis;
      if(!g.axis){
        if(Math.abs(dx)>10&&Math.abs(dx)>Math.abs(dy)){
          if(!g.held){cancel();return;}
          if(g.targets.length>1)g.axis='order';
        }else if(Math.abs(dy)>5&&Math.abs(dy)>=Math.abs(dx))g.axis='time';
      }
      if(g.axis&&!previousAxis){
        clearHold();suppressClick.current=true;setReady(false);latest.current.onDragActive(true);
        if(!g.touch&&!g.held)node.setPointerCapture(g.pointerId);
        if(g.axis==='time')scrollFrame=requestAnimationFrame(autoScroll);
      }
      if(g.axis||g.held){if(event.cancelable)event.preventDefault();event.stopPropagation();}
      if(g.axis==='time')updatePreview(g);
      if(g.axis==='order'){
        const offset=Math.max(g.targets[0].offset,Math.min(g.targets.at(-1)!.offset,dx));
        const targetId=g.targets.reduce((nearest,target)=>Math.abs(target.offset-offset)<Math.abs(nearest.offset-offset)?target:nearest).id;
        if(targetId!==g.targetId){
          g.targetId=targetId;
          latest.current.reorder?.onPreview(targetId,node);
        }
        setHorizontalPreview(offset);
      }
    };
    const end=(event:Event)=>{
      const g=gesture.current;if(!g)return;
      if(g.axis==='time')updatePreview(g);
      clearHold();stopScroll();gesture.current=null;setReady(false);
      if(g.axis||g.held){latest.current.onDragActive(false);event.stopPropagation();}
      const o=latest.current;
      const save=o.busy?undefined:g.axis==='order'&&g.targetId?o.reorder?.onDrop(g.targetId):
        g.axis==='time'&&g.minute!==g.lesson.start_minute?o.onMove(g.lesson,g.minute):undefined;
      if(!save){
        clearLayoutPreview(g);
        setPreview(null);setHorizontalPreview(null);return;
      }
      setSaving(true);
      const settled=()=>{if(mounted){setSaving(false);setPreview(null);setHorizontalPreview(null);}};
      void save.then(settled,settled);
    };
    const pointerDown=(e:PointerEvent)=>{
      if(e.pointerType==='touch')return;
      if(e.isPrimary&&e.button===0)start(e.pointerId,e.clientX,e.clientY,false);
    };
    const pointerMove=(e:PointerEvent)=>{if(gesture.current&&!gesture.current.touch&&gesture.current.pointerId===e.pointerId)move(e.clientX,e.clientY,e);};
    const pointerLeave=(e:PointerEvent)=>{
      const g=gesture.current;
      if(g&&!g.touch&&g.pointerId===e.pointerId&&!g.held&&!g.axis)cancel();
    };
    const pointerUp=(e:PointerEvent)=>{if(gesture.current&&!gesture.current.touch&&gesture.current.pointerId===e.pointerId)end(e);};
    const pointerCancel=()=>{if(gesture.current&&!gesture.current.touch)cancel();};
    const lostCapture=(e:PointerEvent)=>{if(e.target===node)pointerCancel();};
    const touchStart=(e:TouchEvent)=>{
      if(e.touches.length!==1){cancel();return;}
      const t=e.touches[0];start(t.identifier,t.clientX,t.clientY,true);
    };
    const touchMove=(e:TouchEvent)=>{
      if(e.touches.length!==1){cancel();return;}
      const t=e.touches[0];if(gesture.current?.touch&&gesture.current.pointerId===t.identifier)move(t.clientX,t.clientY,e);
    };
    const touchEnd=(e:TouchEvent)=>{if(gesture.current?.touch)end(e);};
    const touchCancel=()=>{if(gesture.current?.touch)cancel();};
    // A second finger can land on another tile or the grid. Cancel every pending
    // hold/drag before the calendar handles its pinch gesture.
    const multiTouch=(e:TouchEvent)=>{if(e.touches.length>1&&gesture.current?.touch)cancel();};
    document.addEventListener('touchstart',multiTouch,{capture:true,passive:true});
    const trackpadPinch=(e:WheelEvent)=>{if(e.ctrlKey&&gesture.current)cancel();};
    document.addEventListener('wheel',trackpadPinch,{capture:true,passive:true});
    node.addEventListener('pointerdown',pointerDown);node.addEventListener('pointermove',pointerMove);
    node.addEventListener('pointerleave',pointerLeave);
    node.addEventListener('pointerup',pointerUp);node.addEventListener('pointercancel',pointerCancel);node.addEventListener('lostpointercapture',lostCapture);
    node.addEventListener('touchstart',touchStart,{passive:true});
    // Prevent native scrolling only after a hold has armed the drag. Changing
    // touch-action mid-gesture would not work and would break ordinary scrolling.
    node.addEventListener('touchmove',touchMove,{passive:false});
    node.addEventListener('touchend',touchEnd);node.addEventListener('touchcancel',touchCancel);
    return()=>{
      mounted=false;clearHold();stopScroll();
      const g=gesture.current;gesture.current=null;
      clearLayoutPreview(g);
      if(g&&(g.held||g.axis))latest.current.onDragActive(false);
      document.removeEventListener('touchstart',multiTouch,true);
      document.removeEventListener('wheel',trackpadPinch,true);
      node.removeEventListener('pointerdown',pointerDown);node.removeEventListener('pointermove',pointerMove);
      node.removeEventListener('pointerleave',pointerLeave);
      node.removeEventListener('pointerup',pointerUp);node.removeEventListener('pointercancel',pointerCancel);node.removeEventListener('lostpointercapture',lostCapture);
      node.removeEventListener('touchstart',touchStart);node.removeEventListener('touchmove',touchMove);
      node.removeEventListener('touchend',touchEnd);node.removeEventListener('touchcancel',touchCancel);
    };
  },[]);
  useEffect(()=>{
    const g=gesture.current;
    if(g&&(options.busy||!options.admin||options.lesson.revision!==g.lesson.revision||options.lesson.date!==g.lesson.date))cancelRef.current();
  },[options.busy,options.admin,options.lesson.revision,options.lesson.date]);
  return {element,preview,horizontalPreview,ready,saving,consumeClick:()=>{
    if(!suppressClick.current)return false;suppressClick.current=false;return true;
  }};
}
