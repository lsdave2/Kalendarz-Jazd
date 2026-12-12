import {test,expect} from '@playwright/test';
import {mouseDrag,touchDrag} from './gestures';

test('month tiles show one dot per scheduled lesson and a matching instructor legend',async({page})=>{
  await page.setViewportSize({width:320,height:780});
  const date='2026-12-17',eventDate='2026-12-18';
  const lesson={date,kind:'individual',status:'scheduled',start_minute:600,bookings:[]};
  const marta={instructor_id:'marta',instructor_name:'Marta',instructor_color:'#34d399'};
  const kasia={instructor_id:'kasia',instructor_name:'Kasia',instructor_color:'#60a5fa'};
  const lessons=[
    {...lesson,...marta,id:'marta-lesson'},
    ...Array.from({length:26},(_,i)=>({...lesson,...kasia,id:`kasia-${i}`})),
    {...lesson,id:'unassigned',instructor_id:null},
    {...lesson,id:'cancelled',status:'cancelled',instructor_id:'ola',instructor_name:'Ola'},
    {...lesson,id:'custom',kind:'custom',instructor_id:null,bookings:[marta,kasia,{...marta,removed:true}]},
    {...lesson,id:'legacy',kind:'custom',instructor_id:null,bookings:[{instructor_name:'Marta'}]},
  ];
  await page.route('**/test-api/rpc',route=>{
    const {name}=route.request().postDataJSON();
    return route.fulfill({json:{result:name==='hb_health'?{admin:false,schema_version:1,instructor_name:'Instructor'}:
      name==='hb_instructor_references'?{clients:[],horses:[],instructors:[],settings:[]}:{lessons,events:[{date:eventDate}],settings:[]}}});
  });
  await page.goto('/#calendar/2026-12');

  const day=page.getByRole('button',{name:date,exact:true}),dots=day.locator('.calendar-lesson-dot');
  await expect(day).toHaveText('17');
  await expect(dots).toHaveCount(30);
  await expect(dots.first()).toHaveCSS('background-color','rgb(96, 165, 250)');
  await expect(dots.nth(26)).toHaveCSS('background-image',/conic-gradient/);
  await expect(dots.nth(27)).toHaveCSS('background-color','rgb(52, 211, 153)');
  await expect(dots.last()).toHaveCSS('background-color','rgb(124, 92, 252)');
  await expect(page.getByRole('button',{name:eventDate,exact:true}).locator('.calendar-lesson-dot')).toHaveCount(0);
  await expect(page.getByRole('list',{name:'Instruktorzy'}).getByRole('listitem')).toHaveText(['Kasia','Marta','Bez instruktora']);
  const box=(await day.boundingBox())!,lastDot=(await dots.last().boundingBox())!;
  expect(lastDot.y+lastDot.height).toBeLessThan(box.y+box.height);
});

test('calendar tab cycles between daily and monthly views',async({page})=>{
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Warsaw'}).format(new Date());
  const calendarTab=page.getByRole('navigation',{name:'Nawigacja'}).getByRole('button',{name:'Kalendarz',exact:true});
  await page.goto('/#calendar/2026-02-12');
  await expect(page.locator('.daily-calendar')).toBeVisible();

  await calendarTab.click();
  await expect(page).toHaveURL(/#calendar\/2026-02$/);
  await expect(page.locator('.calendar-grid')).toBeVisible();

  for(let i=0;i<2;i++){
    await calendarTab.click();
    await expect(page).toHaveURL(new RegExp(`#calendar/${today}$`));
    await expect(page.locator('.daily-calendar')).toBeVisible();
    await calendarTab.click();
    await expect(page).toHaveURL(new RegExp(`#calendar/${today.slice(0,7)}$`));
    await expect(page.locator('.calendar-grid')).toBeVisible();
  }

  await page.getByRole('button',{name:'Ustawienia',exact:true}).click();
  await expect(page).toHaveURL(/#settings$/);
  await calendarTab.click();
  await expect(page).toHaveURL(new RegExp(`#calendar/${today}$`));
  await expect(page.locator('.daily-calendar')).toBeVisible();
});

for(const touch of [false,true])test.describe(touch?'touch month swipes':'mouse month swipes',()=>{
  test.use({hasTouch:touch});
  test('swiping over dates changes months across the year boundary without opening a day',async({page})=>{
    const ranges:any[]=[];
    await page.route('**/test-api/rpc',async route=>{
      const {name,args}=route.request().postDataJSON();
      if(name==='hb_calendar')ranges.push(args);
      await route.fulfill({json:{result:name==='hb_health'?{admin:false,schema_version:1,instructor_name:'Instructor'}:
        name==='hb_instructor_references'?{clients:[],horses:[],instructors:[],settings:[]}:{lessons:[],events:[],settings:[]}}});
    });
    await page.goto('/#calendar/2026-12');
    const calendar=page.locator('.monthly-calendar');
    await expect(calendar).toHaveAttribute('aria-busy','false');
    const swipe=async(dx:number,dy=0)=>{
      const rect=(await page.locator('.calendar-grid').boundingBox())!;
      await (touch?touchDrag:mouseDrag)(page,rect.x+rect.width*.6,rect.y+rect.height*.45,dx,dy);
    };
    await swipe(-110);await expect(page).toHaveURL(/#calendar\/2027-01$/);
    // The hash changes before React starts the asynchronous calendar refresh.
    // Observe the new request before accepting aria-busy=false from that refresh.
    await expect.poll(()=>ranges.at(-1)).toEqual({p_from:'2027-01-01',p_to:'2027-01-31'});
    await expect(calendar).toHaveAttribute('aria-busy','false');
    await expect(page.locator('.daily-calendar')).toHaveCount(0);
    await swipe(110);await expect(page).toHaveURL(/#calendar\/2026-12$/);
    await expect.poll(()=>ranges.at(-1)).toEqual({p_from:'2026-12-01',p_to:'2026-12-31'});
    await expect(calendar).toHaveAttribute('aria-busy','false');
    await swipe(-35);await expect(page).toHaveURL(/#calendar\/2026-12$/);
    await expect(page.locator('.daily-calendar')).toHaveCount(0);
    if(touch)await page.getByRole('button',{name:'2026-12-17',exact:true}).tap();
    else await page.getByRole('button',{name:'2026-12-17',exact:true}).click();
    await expect(page).toHaveURL(/#calendar\/2026-12-17$/);
    await page.getByRole('button',{name:'Widok miesiąca',exact:true}).click();
    await page.getByRole('button',{name:'Poprzedni miesiąc',exact:true}).click();
    await expect(page).toHaveURL(/#calendar\/2026-11$/);
    await page.getByRole('button',{name:'Następny miesiąc',exact:true}).click();
    await expect(page).toHaveURL(/#calendar\/2026-12$/);
  });
});

test.describe('native touch scrolling in month view',()=>{
  test.use({hasTouch:true,viewport:{width:390,height:430}});
  test('vertical gestures scroll without switching months or opening a day',async({page})=>{
    await page.goto('/#calendar/2026-08');
    await expect(page.locator('.monthly-calendar')).toHaveAttribute('aria-busy','false');
    await touchDrag(page,200,300,0,-120);
    await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeGreaterThan(0);
    await expect(page).toHaveURL(/#calendar\/2026-08$/);
    await expect(page.locator('.daily-calendar')).toHaveCount(0);
  });
});
