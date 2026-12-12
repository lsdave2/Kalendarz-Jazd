import {expect,test,type Page} from '@playwright/test';

const app='http://127.0.0.1:5177/';
const email='staff@example.test',password='horse-password';
const id='10000000-0000-4000-8000-000000000001';
const user={id,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{},created_at:'2026-01-01T00:00:00Z'};
const exp=()=>Math.floor(Date.now()/1000)+3600;
const token=(expires:number)=>`${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({sub:id,exp:expires})).toString('base64url')}.fixture`;

async function mockSupabase(page:Page,admin=true){
  const calls:{path:string;body?:Record<string,unknown>;query:URLSearchParams}[]=[];
  await page.route('https://kdnhvunmtfqfkhcxtlqp.supabase.co/**',async route=>{
    const request=route.request(),url=new URL(request.url());
    const path=url.pathname;
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PUT,OPTIONS'};
    if(request.method()==='OPTIONS'){await route.fulfill({status:204,headers});return;}
    const body=request.postData()?request.postDataJSON():undefined;
    calls.push({path,body,query:url.searchParams});
    if(path==='/auth/v1/token'){
      const expires=exp();
      await route.fulfill({headers,json:{access_token:token(expires),refresh_token:'fixture-refresh',expires_in:3600,expires_at:expires,token_type:'bearer',user}});
    }else if(path==='/auth/v1/user')await route.fulfill({headers,json:user});
    else if(path==='/auth/v1/recover')await route.fulfill({headers,json:{}});
    else if(path==='/auth/v1/logout')await route.fulfill({headers,status:204});
    else if(path.endsWith('/hb_health'))await route.fulfill({headers,json:{admin,schema_version:1}});
    else if(path.endsWith('/hb_calendar'))await route.fulfill({headers,json:{lessons:[],events:[],settings:[]}});
    else if(path.endsWith('/hb_references'))await route.fulfill({headers,json:{clients:[],horses:[],instructors:[],settings:[]}});
    else await route.fulfill({headers,status:404});
  });
  return calls;
}

test('signed-out visitors can choose a language and sign in by email without any calendar request',async({page})=>{
  const calls=await mockSupabase(page);
  await page.goto(app+'#calendar/2030-07-12');
  await page.getByLabel('Język',{exact:true}).selectOption('en');
  await expect(page.getByRole('heading',{name:'Staff sign-in'})).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  expect(calls).toHaveLength(0);
  const address=page.getByLabel('Email address');
  await expect(address).toHaveAttribute('type','email');
  await address.fill(email);
  const passwordInput=page.getByLabel('Password',{exact:true});
  await expect(passwordInput).toHaveAttribute('type','password');
  await passwordInput.fill(password);
  await page.getByRole('button',{name:'Show password',exact:true}).click();
  await expect(passwordInput).toHaveAttribute('type','text');
  await expect(passwordInput).toHaveValue(password);
  expect(calls).toHaveLength(0);
  await page.getByRole('button',{name:'Hide password',exact:true}).press('Space');
  await expect(passwordInput).toHaveAttribute('type','password');
  await expect(passwordInput).toHaveValue(password);
  await page.getByRole('button',{name:'Log in',exact:true}).click();
  await expect(page.locator('.daily-calendar')).toBeVisible();
  expect(calls[0].body).toMatchObject({email,password});
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('button',{name:'Logout',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Staff sign-in'})).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
});

test('a signed-in account without membership cannot load the calendar',async({page})=>{
  const calls=await mockSupabase(page,false);
  await page.goto(app);
  await page.getByLabel('Adres e-mail').fill(email);
  await page.getByLabel('Hasło',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Zaloguj',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('To konto nie ma dostępu');
  expect(calls.map(call=>call.path)).toEqual(['/auth/v1/token','/rest/v1/rpc/hb_health']);
});

test('password reset requests use the app URL and provide a generic confirmation',async({page})=>{
  const calls=await mockSupabase(page);
  await page.goto(app+'#settings');
  await page.getByRole('button',{name:'Nie pamiętasz hasła?'}).click();
  await page.getByLabel('Adres e-mail').fill(email);
  await page.getByRole('button',{name:'Wyślij link do zmiany hasła'}).click();
  await expect(page.getByRole('status')).toContainText('Jeśli istnieje konto');
  expect(calls[0].path).toBe('/auth/v1/recover');
  expect(calls[0].body).toMatchObject({email});
  expect(calls[0].query.get('redirect_to')).toBe(app);
});

for(const type of ['invite','recovery'])test(`a valid ${type} link opens password setup and keeps it through reload`,async({page})=>{
  const calls=await mockSupabase(page);
  const expires=exp();
  await page.goto(app+`#access_token=${token(expires)}&expires_in=3600&expires_at=${expires}&refresh_token=fixture-refresh&token_type=bearer&type=${type}`);
  await expect(page.getByRole('heading',{name:'Ustaw nowe hasło'})).toBeVisible();
  await expect(page).toHaveURL(app);
  await page.reload();
  await expect(page.getByRole('heading',{name:'Ustaw nowe hasło'})).toBeVisible();
  expect(calls.some(call=>call.path.endsWith('/hb_calendar'))).toBe(false);
  await page.getByLabel('Nowe hasło',{exact:true}).fill(password);
  await page.getByLabel('Powtórz nowe hasło').fill('other-password');
  await page.getByRole('button',{name:'Zapisz hasło'}).click();
  await expect(page.getByRole('alert')).toContainText('Hasła muszą być takie same');
  await page.getByLabel('Powtórz nowe hasło').fill(password);
  await page.getByRole('button',{name:'Zapisz hasło'}).click();
  await expect(page.locator('.calendar-grid')).toBeVisible();
  expect(calls.find(call=>call.path==='/auth/v1/user'&&call.body)?.body).toMatchObject({password});
});

test('an expired reset link lets staff request a fresh one',async({page})=>{
  await mockSupabase(page);
  await page.goto(app+'#error=access_denied&error_code=otp_expired');
  await expect(page.getByRole('alert')).toContainText('Link wygasł lub jest nieprawidłowy');
  await expect(page.getByRole('button',{name:'Wyślij link do zmiany hasła'})).toBeVisible();
  await expect(page).toHaveURL(app);
});
