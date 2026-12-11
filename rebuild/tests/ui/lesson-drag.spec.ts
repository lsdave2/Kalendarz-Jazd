import {test,expect,type Locator,type Page} from '@playwright/test';
import {mouseDrag} from './gestures';

function tilePosition(tile:Locator){
  return tile.evaluate(node=>{
    const bounds=node.getBoundingClientRect(),style=getComputedStyle(node);
    const schedule=node.closest('.day-schedule')!.getBoundingClientRect();
    const width=parseFloat(style.width),height=parseFloat(style.height);
    // Measure against the grid to exclude the page entrance and tile hover effects.
    return {x:bounds.left-schedule.left+(bounds.width-width)/2,y:bounds.top-schedule.top+(bounds.height-height)/2,width};
  });
}

async function holdPointer(page:Page,input:'mouse'|'touch',x:number,y:number){
  const touch=input==='touch'?await page.context().newCDPSession(page):null;
  if(touch)await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  else{await page.mouse.move(x,y);await page.mouse.down();}
  return {
    async move(x:number,y:number){
      if(touch)await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y}]});
      else await page.mouse.move(x,y,{steps:10});
    },
    async release(){
      if(touch)await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      else await page.mouse.up();
    },
    async close(){await touch?.detach();}
  };
}

for(const input of ['mouse','touch'] as const)test.describe(`${input} lesson preview`,()=>{
  test.use({hasTouch:input==='touch'});
  test('a held sideways drag previews and saves overlapping tile positions without changing their times',async({page,request})=>{
    const rpc=async(name:string,args:Record<string,unknown>={})=>{
      const response=await request.post('/test-api/rpc',{data:{name,args}});
      expect(response.ok()).toBeTruthy();return (await response.json()).result;
    };
    const date=input==='mouse'?'2026-10-12':'2026-10-13',refs=await rpc('hb_references');
    const fixtures=[['Sideways 1',660,60],['Sideways 2 with a longer title',600,90],['Neighbor lesson',570,60]] as const;
    for(const [index,[title,start,duration]] of fixtures.entries()){
      await rpc('hb_save_lesson',{p_operation_id:crypto.randomUUID(),p_expected_revision:null,
        p_lesson:{id:crypto.randomUUID(),date,start_minute:start,duration_minutes:duration,kind:'individual',title,
          bookings:[{id:crypto.randomUUID(),client_id:refs.clients[index%refs.clients.length].id,billing_mode:'cash',cash_amount:100,attendance:'attended'}]}});
    }
    await page.goto('/#calendar/'+date);
    const first=page.getByRole('button',{name:'Edytuj lekcję Sideways 1 o 11:00',exact:true});
    const second=page.getByRole('button',{name:'Edytuj lekcję Sideways 2 with a longer title o 10:00',exact:true});
    const neighbor=page.getByRole('button',{name:'Edytuj lekcję Neighbor lesson o 09:30',exact:true});
    await expect(first).toBeVisible();await expect(second).toBeVisible();
    const ready=page.getByRole('button',{name:'Dodaj lekcję',exact:true});await expect(ready).toBeEnabled();
    let writes=0;
    page.on('request',req=>{
      if(req.url().endsWith('/test-api/rpc')&&req.postDataJSON().name==='hb_reorder_lesson_tiles')writes++;
    });
    const positions=()=>Promise.all([tilePosition(second),tilePosition(neighbor)]);
    const swap=async()=>{
      const [heldBounds,targetBounds,other,neighborBefore]=await Promise.all([first.boundingBox(),second.boundingBox(),tilePosition(second),tilePosition(neighbor)]);
      const x=heldBounds!.x+heldBounds!.width/2,y=heldBounds!.y+20,targetX=targetBounds!.x+targetBounds!.width/2;
      const writesBefore=writes;
      const pointer=await holdPointer(page,input,x,y);
      let projected:Awaited<ReturnType<typeof positions>>;
      try{
        await expect(first).toHaveClass(/long-press-ready/);
        await expect(first).toHaveCSS('outline-style','solid');
        await expect(second).toHaveCSS('outline-style','none');
        await pointer.move(targetX,y);
        await expect(second).toHaveClass(/lesson-layout-preview/);
        await expect(neighbor).toHaveClass(/lesson-layout-preview/);
        await expect.poll(async()=>Math.abs((await tilePosition(second)).x-other.x)).toBeGreaterThan(30);
        await pointer.move(x,y);
        await expect(second).not.toHaveClass(/lesson-layout-preview/);
        await expect.poll(async()=>Math.abs((await tilePosition(second)).x-other.x)).toBeLessThan(1);
        expect(writes).toBe(writesBefore);
        await pointer.move(targetX,y);
        await expect(second).toHaveClass(/lesson-layout-preview/);
        await expect.poll(async()=>await second.evaluate(node=>node.getAnimations().length)).toBe(0);
        projected=await positions();
        expect(Math.abs(projected[1].x-neighborBefore.x)).toBeGreaterThan(30);
        expect(projected[0].y).toBeCloseTo(other.y,1);
        expect(projected[1].y).toBeCloseTo(neighborBefore.y,1);
        expect(writes).toBe(writesBefore);
        await pointer.release();
      }finally{await pointer.close();}
      await expect(page.getByRole('status')).toContainText('Zapisano w bazie.');
      await expect(ready).toBeEnabled();
      const saved=await positions();
      for(const [index,bounds] of saved.entries()){
        expect(bounds.x).toBeCloseTo(projected[index].x,0);
        expect(bounds.width).toBeCloseTo(projected[index].width,0);
      }
    };
    const leftOfFirst=async()=>{
      const [a,b]=await Promise.all([first.boundingBox(),second.boundingBox()]);
      return a&&b?b.x<a.x:null;
    };
    expect(await leftOfFirst()).toBe(false);
    await swap();
    await expect.poll(leftOfFirst).toBe(true);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(date+'$'));
    await page.reload();await expect(first).toBeVisible();await expect(second).toBeVisible();
    expect(await leftOfFirst()).toBe(true);
    await expect(first).toHaveAttribute('data-end-minute','720');
    await expect(second).toHaveAttribute('data-end-minute','690');
    await expect(neighbor).toHaveAttribute('data-end-minute','630');
    await swap();
    await expect.poll(leftOfFirst).toBe(false);
  });

  test('a held vertical drag previews leaving and joining overlap groups before saving the new time',async({page,request})=>{
    const rpc=async(name:string,args:Record<string,unknown>={})=>{
      const response=await request.post('/test-api/rpc',{data:{name,args}});
      expect(response.ok()).toBeTruthy();return (await response.json()).result;
    };
    const date=input==='mouse'?'2026-10-14':'2026-10-15',refs=await rpc('hb_references');
    const fixtures=[['Vertical lesson',540,60],['Previous overlap',570,30],['New overlap with a longer title',630,60]] as const;
    for(const [index,[title,start,duration]] of fixtures.entries()){
      await rpc('hb_save_lesson',{p_operation_id:crypto.randomUUID(),p_expected_revision:null,
        p_lesson:{id:crypto.randomUUID(),date,start_minute:start,duration_minutes:duration,kind:'individual',title,
          bookings:[{id:crypto.randomUUID(),client_id:refs.clients[index%refs.clients.length].id,billing_mode:'cash',cash_amount:100,attendance:'attended'}]}});
    }
    await page.goto('/#calendar/'+date);
    const tile=page.getByRole('button',{name:'Edytuj lekcję Vertical lesson o 09:00',exact:true});
    const previous=page.getByRole('button',{name:'Edytuj lekcję Previous overlap o 09:30',exact:true});
    const next=page.getByRole('button',{name:'Edytuj lekcję New overlap with a longer title o 10:30',exact:true});
    const ready=page.getByRole('button',{name:'Dodaj lekcję',exact:true});await expect(ready).toBeEnabled();
    const [bounds,previousBefore,nextBefore]=await Promise.all([tile.boundingBox(),tilePosition(previous),tilePosition(next)]);
    const height=await page.locator('.hour-line:not(.half-hour)').nth(1).evaluate(node=>parseFloat(node.style.top));
    const x=bounds!.x+bounds!.width/2,y=bounds!.y+20;
    let writes=0;
    page.on('request',req=>{
      if(req.url().endsWith('/test-api/rpc')&&req.postDataJSON().name==='hb_move_lesson_time')writes++;
    });
    const pointer=await holdPointer(page,input,x,y);
    const positions=(held:Locator)=>Promise.all([tilePosition(held),tilePosition(previous),tilePosition(next)]);
    let projected:Awaited<ReturnType<typeof positions>>;
    try{
      await expect(tile).toHaveClass(/long-press-ready/);
      await pointer.move(x,y+height);
      await expect(previous).toHaveClass(/lesson-layout-preview/);
      await expect(next).toHaveClass(/lesson-layout-preview/);
      await pointer.move(x,y);
      await expect(previous).not.toHaveClass(/lesson-layout-preview/);
      await expect(next).not.toHaveClass(/lesson-layout-preview/);
      expect(writes).toBe(0);
      await pointer.move(x,y+height);
      await expect(next).toHaveClass(/lesson-layout-preview/);
      await expect.poll(async()=>{
        const [heldAnimations,nextAnimations]=await Promise.all([tile,next].map(locator=>locator.evaluate(node=>node.getAnimations().length)));
        return heldAnimations+nextAnimations;
      }).toBe(0);
      projected=await positions(tile);
      expect(projected[1].width).toBeGreaterThan(previousBefore.width);
      expect(projected[2].width).toBeLessThan(nextBefore.width);
      expect(projected[1].y).toBeCloseTo(previousBefore.y,1);
      expect(projected[2].y).toBeCloseTo(nextBefore.y,1);
      expect(writes).toBe(0);
      await pointer.release();
    }finally{await pointer.close();}
    await expect(ready).toBeEnabled();
    const saved=page.getByRole('button',{name:'Edytuj lekcję Vertical lesson o 10:00',exact:true});
    await expect(saved).toHaveAttribute('data-end-minute','660');
    for(const [index,bounds] of (await positions(saved)).entries()){
      expect(bounds.x).toBeCloseTo(projected[index].x,0);
      expect(bounds.y).toBeCloseTo(projected[index].y,0);
      expect(bounds.width).toBeCloseTo(projected[index].width,0);
    }
    expect(writes).toBe(1);
  });
});

for(const origin of [0,1,2])test(`vertical drag preserves the ${['left','middle','right'][origin]} lane through partial and exact overlaps`,async({page,request})=>{
  const rpc=async(name:string,args:Record<string,unknown>={})=>{
    const response=await request.post('/test-api/rpc',{data:{name,args}});
    expect(response.ok()).toBeTruthy();return (await response.json()).result;
  };
  const date=`2026-10-${16+origin}`,refs=await rpc('hb_references');
  const ids=Array.from({length:5},()=>crypto.randomUUID()).sort();
  const fixtures=[['Origin A',540,60],['Origin B',540,60],['Origin C',540,60],['Target A',615,60],['Target B',660,60]] as const;
  for(const [index,[title,start,duration]] of fixtures.entries()){
    await rpc('hb_save_lesson',{p_operation_id:crypto.randomUUID(),p_expected_revision:null,
      p_lesson:{id:ids[index],date,start_minute:start,duration_minutes:duration,kind:'individual',title,
        bookings:[{id:crypto.randomUUID(),client_id:refs.clients[index%refs.clients.length].id,billing_mode:'cash',cash_amount:100,attendance:'attended'}]}});
  }
  await page.goto('/#calendar/'+date);
  const held=page.locator(`[data-lesson-id="${ids[origin]}"]`),peer=page.locator(`[data-lesson-id="${ids[3]}"]`);
  const secondPeer=page.locator(`[data-lesson-id="${ids[4]}"]`);
  const ready=page.getByRole('button',{name:'Dodaj lekcję',exact:true});await expect(ready).toBeEnabled();
  const bounds=(await held.boundingBox())!,x=bounds.x+bounds.width*(origin===1?.4:.5),y=bounds.y+20;
  const hour=await page.locator('.hour-line:not(.half-hour)').nth(1).evaluate(node=>parseFloat(node.style.top));
  const pointer=await holdPointer(page,'mouse',x,y);
  let projected:Awaited<ReturnType<typeof tilePosition>>;
  const placement=async()=>{
    const [a,b,c]=await Promise.all([tilePosition(held),tilePosition(peer),tilePosition(secondPeer)]);
    return [b,c].filter(tile=>tile.x<a.x-1).length;
  };
  try{
    await expect(held).toHaveClass(/long-press-ready/);
    // At 10:00 there are two visible lanes. At 10:15 and 10:30 there are three.
    for(const minute of [600,615,630]){
      await pointer.move(x,y+(minute-540)*hour/60);
      const expected=minute===600?(origin===2?1:0):origin;
      await expect.poll(placement).toBe(expected);
    }
    await expect.poll(async()=>await held.evaluate(node=>node.getAnimations().length)).toBe(0);
    projected=await tilePosition(held);
    await pointer.release();
  }finally{await pointer.close();}
  await expect(ready).toBeEnabled();
  await expect(held).toHaveAttribute('data-end-minute','690');
  expect((await tilePosition(held)).x).toBeCloseTo(projected.x,0);
  await page.reload();await expect(held).toHaveAttribute('data-end-minute','690');
  expect(await placement()).toBe(origin);
});

test('vertical drag adapts to odd and even destination counts using the grab point for ties',async({page,request})=>{
  test.setTimeout(60000);
  const rpc=async(name:string,args:Record<string,unknown>={})=>{
    const response=await request.post('/test-api/rpc',{data:{name,args}});
    expect(response.ok()).toBeTruthy();return (await response.json()).result;
  };
  const refs=await rpc('hb_references');
  const cases=[
    {from:2,to:3,source:0,grip:.5,target:0},
    {from:2,to:3,source:1,grip:.5,target:2},
    {from:3,to:4,source:1,grip:.2,target:1},
    {from:3,to:4,source:1,grip:.8,target:2},
    {from:4,to:3,source:1,grip:.5,target:1},
    {from:4,to:3,source:2,grip:.5,target:1},
    {from:5,to:3,source:1,grip:.15,target:0},
    {from:5,to:3,source:1,grip:.9,target:1},
  ];
  for(const [index,{from,to,source,grip,target}] of cases.entries()){
    const date=`2026-10-${22+index}`,ids=Array.from({length:from+to-1},()=>crypto.randomUUID()).sort();
    for(const [i,id] of ids.entries()){
      await rpc('hb_save_lesson',{p_operation_id:crypto.randomUUID(),p_expected_revision:null,
        p_lesson:{id,date,start_minute:i<from?600:720,duration_minutes:60,kind:'individual',title:`Riding lesson ${i+1}`,
          bookings:[{id:crypto.randomUUID(),client_id:refs.clients[i%refs.clients.length].id,billing_mode:'cash',cash_amount:100,attendance:'attended'}]}});
    }
    await page.goto('/#calendar/'+date);
    await page.reload();
    const held=page.locator(`[data-lesson-id="${ids[source]}"]`);
    const peers=ids.slice(from).map(id=>page.locator(`[data-lesson-id="${id}"]`));
    const ready=page.getByRole('button',{name:'Dodaj lekcję',exact:true});await expect(ready).toBeEnabled();
    await expect(held).toBeVisible();
    const bounds=(await held.boundingBox())!,x=bounds.x+bounds.width*grip,y=bounds.y+20;
    const hour=await page.locator('.hour-line:not(.half-hour)').nth(1).evaluate(node=>parseFloat(node.style.top));
    const lane=async()=>{
      const [moved,...others]=await Promise.all([held,...peers].map(tilePosition));
      return others.filter(peer=>peer.x<moved.x-1).length;
    };
    const pointer=await holdPointer(page,'mouse',x,y);
    try{
      await expect(held).toHaveClass(/long-press-ready/);
      await pointer.move(x,y+2.25*hour);
      await expect(held).toHaveClass(/lesson-time-dragging/);
      await expect.poll(async()=>await held.evaluate(node=>node.getAnimations().length)).toBe(0);
      await expect.poll(lane,{message:`${from} to ${to}, grab ${grip}`}).toBe(target);
      await pointer.release();
    }finally{await pointer.close();}
    await expect(ready).toBeEnabled();
    await expect(held).toHaveAttribute('data-end-minute','795');
    expect(await lane()).toBe(target);
    const positions=await Promise.all(peers.map(tilePosition));
    expect(positions.map(peer=>peer.x)).toEqual(positions.map(peer=>peer.x).sort((a,b)=>a-b));
  }
});

test('a lost drag response retries the same transaction, persists the new time and retains one audited move',async({page,request})=>{
  const rpc=async(name:string,args:Record<string,unknown>={})=>{
    const response=await request.post('/test-api/rpc',{data:{name,args}});
    expect(response.ok()).toBeTruthy();return (await response.json()).result;
  };
  const current=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Warsaw'}).format(new Date());
  const prior=new Date(current+'T12:00:00Z');prior.setUTCDate(prior.getUTCDate()-1);
  const date=prior.toISOString().slice(0,10),refs=await rpc('hb_references');
  const id=crypto.randomUUID(),bookingId=crypto.randomUUID();
  const saved=await rpc('hb_save_lesson',{p_operation_id:crypto.randomUUID(),p_expected_revision:null,
    p_lesson:{id,date,start_minute:780,duration_minutes:60,kind:'individual',title:'Drag retry',notes:'Preserve these notes',
      bookings:[{id:bookingId,client_id:refs.clients[0].id,billing_mode:'cash',cash_amount:175,attendance:'attended'}]}});
  const moves:any[]=[];let loseResponse=true;
  await page.route('**/test-api/rpc',async route=>{
    const body=route.request().postDataJSON();
    if(body.name!=='hb_move_lesson_time'){await route.continue();return;}
    moves.push(body.args);
    if(loseResponse){loseResponse=false;await route.fetch();await route.abort('failed');return;}
    await route.continue();
  });
  await page.goto('/#calendar/'+date);
  const tile=page.getByRole('button',{name:'Edytuj lekcję Drag retry o 13:00',exact:true});
  await expect(tile).toBeVisible();await expect(page.getByRole('button',{name:'Dodaj lekcję',exact:true})).toBeEnabled();
  const height=await page.locator('.hour-line:not(.half-hour)').nth(1).evaluate(n=>parseFloat((n as HTMLElement).style.top));
  const drag=async()=>{const rect=(await tile.boundingBox())!;await mouseDrag(page,rect.x+rect.width/2,rect.y+20,0,height);};
  await drag();await expect(page.getByRole('status')).toBeVisible();
  await expect(page.locator('.lesson-tile.dragging')).toHaveCount(0);await expect(tile).toBeVisible();
  await expect(page.getByRole('button',{name:'Dodaj lekcję',exact:true})).toBeEnabled();
  await drag();
  const moved=page.getByRole('button',{name:'Edytuj lekcję Drag retry o 14:00',exact:true});
  await expect(moved).toBeVisible();await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(moves).toHaveLength(2);expect(moves[0]).toEqual(moves[1]);
  expect(moves[0]).toMatchObject({p_lesson_id:id,p_expected_revision:saved.revision,p_start_minute:840});
  await page.reload();await expect(moved).toBeVisible();
  const snapshot=await rpc('hb_export_snapshot'),lesson=snapshot.data.lessons.find((x:any)=>x.id===id);
  expect(lesson).toMatchObject({start_minute:840,revision:saved.revision+1,notes:'Preserve these notes',date});
  const booking=snapshot.data.bookings.find((x:any)=>x.id===bookingId);
  expect(booking).toMatchObject({client_id:saved.bookings[0].client_id,billing_mode:'cash',cash_amount:175,attendance:'attended',removed:false});
  expect(snapshot.data.credit_entries.filter((x:any)=>x.booking_id===bookingId)).toHaveLength(0);
  const audit=snapshot.data.audit_events.filter((x:any)=>x.operation_id===moves[0].p_operation_id&&x.table_name==='lessons');
  expect(audit).toHaveLength(1);expect(audit[0].before_row.start_minute).toBe(780);expect(audit[0].after_row.start_minute).toBe(840);
});
