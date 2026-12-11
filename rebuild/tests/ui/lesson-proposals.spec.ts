import {expect,test} from '@playwright/test';

test('instructor proposals are visible to both roles and require admin acceptance',async({browser,page})=>{
  const instructor=await browser.newContext({viewport:{width:390,height:844},baseURL:'http://127.0.0.1:5175'});
  try {
    await instructor.route('**/test-api/rpc',route=>route.continue({
      headers:{...route.request().headers(),'x-horsebook-test-role':'kasia'},
    }));
    const employee=await instructor.newPage();
    const date='2030-07-12',url='/#calendar/'+date;
    await employee.goto('/#calendar/'+date.slice(0,7));
    await expect(employee.locator('.monthly-calendar')).toHaveAttribute('aria-busy','false');
    await expect(employee.getByRole('button',{name:'Zmiany do przeglądu'})).toHaveCount(0);
    await employee.getByRole('button',{name:date,exact:true}).click();
    const nav=employee.getByRole('navigation');
    await expect(nav.getByRole('button',{name:'Klienci'})).toHaveCount(0);
    await expect(nav.getByRole('button',{name:'Finanse'})).toHaveCount(0);
    await employee.getByRole('button',{name:'Dodaj lekcję'}).click();
    const creation=employee.getByRole('dialog',{name:'Nowa jazda'});
    await expect(creation).toBeVisible();
    await expect(creation.getByRole('switch',{name:'Powielaj'})).toHaveCount(0);
    await expect(creation.getByRole('switch',{name:'Tryb karnetu'})).toHaveCount(0);
    await creation.getByLabel('Imię klienta',{exact:true}).fill('Propozycja testowa');
    await creation.getByRole('button',{name:'Zaproponuj zmianę'}).click();
    await expect(creation).toBeHidden();
    await expect(employee.locator('.lesson-tile')).toHaveCount(0);

    await employee.getByRole('button',{name:'Zmiany do przeglądu'}).click();
    const instructorQueue=employee.getByRole('dialog',{name:'Zmiany do przeglądu'});
    await expect(instructorQueue.getByText('Zgłosili: Kasia')).toBeVisible();
    await expect(instructorQueue.getByRole('button',{name:'Akceptuj'})).toHaveCount(0);
    await expect(instructorQueue.getByRole('button',{name:'Odrzuć'})).toHaveCount(0);

    await page.goto(url);
    await expect(page.getByRole('button',{name:'Przejrzyj kredyty'})).toBeVisible();
    await page.getByRole('button',{name:'Zmiany do przeglądu'}).click();
    const adminQueue=page.getByRole('dialog',{name:'Zmiany do przeglądu'});
    await expect(adminQueue.getByText('Zgłosili: Kasia')).toBeVisible();
    await adminQueue.getByRole('button',{name:'Akceptuj'}).click();
    await expect(adminQueue.getByText('Brak oczekujących zmian w kalendarzu.')).toBeVisible();
    await adminQueue.getByRole('button',{name:'Zamknij',exact:true}).click();
    await expect(page.getByRole('button',{name:/Edytuj lekcję Propozycja testowa/})).toBeVisible();

    await employee.reload();
    await employee.getByRole('button',{name:/Edytuj lekcję Propozycja testowa/}).click();
    const edit=employee.getByRole('dialog',{name:'Edytuj lekcję'});
    await expect(edit.getByLabel('Imię klienta',{exact:true})).toHaveValue('Propozycja testowa');
    await expect(edit.getByRole('button',{name:'Usuń lekcję'})).toHaveCount(0);
    await expect(edit.getByRole('switch',{name:'Powielaj'})).toHaveCount(0);
    await expect(edit.getByRole('switch',{name:'Tryb karnetu'})).toHaveCount(0);
    await edit.getByLabel('Czas trwania',{exact:true}).selectOption('90');
    await edit.getByRole('button',{name:'Zaproponuj zmianę'}).click();
    await expect(edit).toBeHidden();
    await page.getByRole('button',{name:'Zmiany do przeglądu'}).click();
    await expect(adminQueue.getByText('90 min',{exact:true})).toBeVisible();
    await adminQueue.getByRole('button',{name:'Odrzuć'}).click();
    await expect(adminQueue.getByText('Brak oczekujących zmian w kalendarzu.')).toBeVisible();
    await adminQueue.getByRole('button',{name:'Zamknij',exact:true}).click();
    await page.getByRole('button',{name:/Edytuj lekcję Propozycja testowa/}).click();
    await expect(page.getByLabel('Czas trwania',{exact:true})).toHaveValue('60');
  }finally{
    await instructor.close();
  }
});
