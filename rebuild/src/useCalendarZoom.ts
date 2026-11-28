import {useEffect,useLayoutEffect,useRef,useState} from 'react';

export function useCalendarZoom(baseHeight:number,onPinch:()=>void){
  const schedule=useRef<HTMLDivElement>(null),[zoom,setZoom]=useState(1);
  const slotHeight=baseHeight*zoom;
  const latest=useRef({slotHeight,baseHeight,onPinch});latest.current={slotHeight,baseHeight,onPinch};
  const anchor=useRef<{hour:number;y:number}|null>(null);
  useLayoutEffect(()=>{
    const point=anchor.current,node=schedule.current;
    if(point&&node)window.scrollBy({top:node.getBoundingClientRect().top+point.hour*slotHeight-point.y,behavior:'instant'});
    anchor.current=null;
  },[slotHeight]);
  useEffect(()=>{
    const node=schedule.current!;
    let pinching=false,gesture:{ids:number[];distance:number;height:number;hour:number}|null=null;
    const distance=(a:Touch,b:Touch)=>Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
    const start=(e:TouchEvent)=>{
      if(e.touches.length<2)return;
      pinching=true;latest.current.onPinch();
      const a=e.touches[0],b=e.touches[1],span=distance(a,b);
      gesture={ids:[a.identifier,b.identifier],distance:Math.max(1,span),height:latest.current.slotHeight,
        hour:((a.clientY+b.clientY)/2-node.getBoundingClientRect().top)/latest.current.slotHeight};
      if(e.cancelable)e.preventDefault();
    };
    const move=(e:TouchEvent)=>{
      if(!pinching)return;
      if(e.cancelable)e.preventDefault();e.stopPropagation();
      if(!gesture||e.touches.length!==2)return;
      const a=Array.from(e.touches).find(t=>t.identifier===gesture!.ids[0]),b=Array.from(e.touches).find(t=>t.identifier===gesture!.ids[1]);
      if(!a||!b)return;
      anchor.current={hour:gesture.hour,y:(a.clientY+b.clientY)/2};
      setZoom(Math.max(.4,Math.min(3,gesture.height*distance(a,b)/gesture.distance/latest.current.baseHeight)));
    };
    const end=(e:TouchEvent)=>{
      if(!pinching)return;
      e.stopPropagation();
      if(e.touches.length<2)gesture=null;
      if(!e.touches.length){pinching=false;anchor.current=null;}
    };
    // Browsers expose laptop trackpad pinches as Ctrl+wheel events. Leave
    // ordinary trackpad scrolling alone and prevent page zoom only on the grid.
    const wheel=(e:WheelEvent)=>{
      if(!e.ctrlKey)return;
      e.preventDefault();latest.current.onPinch();
      anchor.current={hour:(e.clientY-node.getBoundingClientRect().top)/latest.current.slotHeight,y:e.clientY};
      const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?window.innerHeight:1);
      setZoom(current=>Math.max(.4,Math.min(3,current*Math.exp(-delta*.01))));
    };
    node.addEventListener('touchstart',start,{passive:false,capture:true});
    node.addEventListener('touchmove',move,{passive:false,capture:true});
    node.addEventListener('touchend',end,{capture:true});node.addEventListener('touchcancel',end,{capture:true});
    node.addEventListener('wheel',wheel,{passive:false});
    return()=>{
      node.removeEventListener('touchstart',start,true);node.removeEventListener('touchmove',move,true);
      node.removeEventListener('touchend',end,true);node.removeEventListener('touchcancel',end,true);
      node.removeEventListener('wheel',wheel);
    };
  },[]);
  return {schedule,slotHeight};
}
