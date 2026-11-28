import {test,expect,type Page} from '@playwright/test';
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Warsaw'}).format(new Date());
const booking=(name:string,horse:string|null,instructor='i')=>({id:name,client_name:name,horse_name:horse,instructor_id:instructor,removed:false,attendance:'unknown'});
const lesson=(id:string,start:number,kind:string,bookings:any[],instructor='i')=>({id,date:today,start_minute:start,duration_minutes:60,kind,bookings,instructor_id:instructor,status:'scheduled'});
async function setup(page:Page){
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(text:string)=>{(window as any).copiedSchedule=text;}}});
  });
  await page.route('**/test-api/rpc',async route=>{
    const {name,args}=route.request().postDataJSON();
    let result:any=0;
    if(name==='hb_health')result={admin:true,schema_version:1};
    if(name==='hb_references')result={clients:[],horses:[],instructors:[{id:'i',name:'Ola'},{id:'j',name:'Jan'}],settings:[]};
    if(name==='hb_calendar')result={settings:[],lessons:args.p_from===today&&args.p_to===today?[
      lesson('group',1020,'group',[booking('Kasia','Kadet'),booking('Ania','Sakwa'),{...booking('Removed','X'),removed:true}]),
      lesson('individual',960,'individual',[booking('Kornelia','Rubin')]),
      lesson('no-horse',1080,'individual',[booking('Zosia',null)]),
      lesson('other',900,'individual',[booking('Other',null,'j')],'j'),
      {...lesson('cancelled',800,'individual',[booking('Cancelled',null)]),status:'cancelled'},
      lesson('custom',1140,'custom',[booking('Guest',null),booking('Other guest','X','j'),{...booking('Cancelled guest','X'),attendance:'cancelled'}],'j'),
    ]:[]};
    await route.fulfill({json:{result}});
  });
  await page.goto('/#settings');
  await page.getByRole('button',{name:'Udostępnij plan',exact:true}).click();
  return page.getByRole('dialog',{name:'Udostępnij plan',exact:true});
}
test('shares the selected instructor’s chronological schedule and closes after copying',async({page})=>{
  const dialog=await setup(page);
  await expect(dialog.getByLabel('Data',{exact:true})).toHaveValue(today);
  await expect(dialog.getByRole('button',{name:'Kopiuj tekst'})).toBeDisabled();
  await dialog.getByLabel('Instruktor',{exact:true}).selectOption('i');
  const expected='16:00-17:00 indywidualna\nKornelia, Rubin\n17:00-18:00 grupowa\nKasia, Kadet\nAnia, Sakwa\n18:00-19:00 indywidualna\nZosia\n19:00-20:00 niestandardowa\nGuest';
  await expect(dialog.getByLabel('Plan zajęć')).toHaveValue(expected);
  await dialog.getByRole('button',{name:'Kopiuj tekst'}).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).copiedSchedule)).toBe(expected);
});
test('updates instructor and date, and keeps the preview available if clipboard access fails',async({page})=>{
  const dialog=await setup(page);
  await dialog.getByLabel('Instruktor',{exact:true}).selectOption('j');
  await expect(dialog.getByLabel('Plan zajęć')).toHaveValue('15:00-16:00 indywidualna\nOther\n19:00-20:00 niestandardowa\nOther guest, X');
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw new Error('denied');};});
  await dialog.getByRole('button',{name:'Kopiuj tekst'}).click();
  await expect(dialog.getByRole('alert')).toContainText('Nie udało się skopiować tekstu');
  await expect(dialog.getByLabel('Plan zajęć')).not.toHaveValue('');
  await dialog.getByLabel('Data',{exact:true}).fill('2020-01-02');
  await expect(dialog.getByLabel('Plan zajęć')).toHaveValue('');
  await expect(dialog.getByLabel('Plan zajęć')).toHaveAttribute('placeholder','Brak lekcji w wybranym dniu.');
  await expect(dialog.getByRole('button',{name:'Kopiuj tekst'})).toBeDisabled();
});
