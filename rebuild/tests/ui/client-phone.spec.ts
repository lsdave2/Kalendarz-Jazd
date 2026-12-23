import {test,expect} from '@playwright/test';

test('pick only phone numbers and preserve the draft on cancellation or missing numbers',async({page})=>{
  await page.addInitScript(()=>{
    const results=[[{tel:[' +48 123 ']}],[],[{}],[{tel:['123','456']}]];
    Object.defineProperty(navigator,'contacts',{value:{
      async select(properties:string[],options:{multiple:boolean}){
        if(properties.join()!=='tel'||options.multiple!==false)throw Error('Unexpected request');
        return results.shift();
      }
    }});
  });
  await page.goto('/#accounts');
  await page.getByRole('button',{name:'Klienci',exact:true}).click();
  await page.getByRole('button',{name:'Dodaj',exact:true}).click();
  const phone=page.getByLabel('Numer telefonu (opcjonalnie)');
  const book=page.getByRole('button',{name:'Wybierz z kontaktów'});
  await book.click();
  await expect(phone).toHaveValue('+48 123');
  await book.click();
  await expect(phone).toHaveValue('+48 123');
  await book.click();
  await expect(page.getByText('Kontakt nie ma dostępnego numeru telefonu.')).toBeVisible();
  await expect(phone).toHaveValue('+48 123');
  await book.click();
  await page.getByRole('combobox',{name:'Wybierz numer telefonu'}).selectOption('456');
  await expect(phone).toHaveValue('456');
});

test('add, edit and clear a client phone number across reloads',async({page})=>{
  await page.goto('/#accounts');
  await page.getByRole('button',{name:'Klienci',exact:true}).click();
  await page.getByRole('button',{name:'Dodaj',exact:true}).click();
  let modal=page.getByRole('dialog');
  await modal.getByLabel('Nazwa',{exact:true}).fill('Phone UI client');
  await modal.getByLabel('Numer telefonu (opcjonalnie)').fill('+48 012 345 678');
  await modal.getByRole('button',{name:'Zapisz',exact:true}).click();
  await expect(modal).toHaveCount(0);
  await page.reload();
  const card=page.locator('.package-card').filter({hasText:'Phone UI client'});
  await expect(card).toContainText('+48 012 345 678');
  await card.getByRole('button',{name:'Edytuj: Phone UI client',exact:true}).click();
  modal=page.getByRole('dialog');
  await expect(modal.getByLabel('Numer telefonu (opcjonalnie)')).toHaveValue('+48 012 345 678');
  await modal.getByLabel('Numer telefonu (opcjonalnie)').fill('00123 456');
  await modal.getByRole('button',{name:'Zapisz',exact:true}).click();
  await expect(card).toContainText('00123 456');
  await card.getByRole('button',{name:'Edytuj: Phone UI client',exact:true}).click();
  await page.getByLabel('Numer telefonu (opcjonalnie)').fill('');
  await page.getByRole('button',{name:'Zapisz',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await expect(card).not.toContainText('00123 456');
  await card.getByRole('button',{name:'Edytuj: Phone UI client',exact:true}).click();
  await expect(page.getByLabel('Numer telefonu (opcjonalnie)')).toHaveValue('');
});
