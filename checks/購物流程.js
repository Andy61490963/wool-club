import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createSite } from '../server.js';

const server = createSite({dbPath:':memory:',secure:false});
server.listen(0,'127.0.0.1');
await once(server,'listening');
let browser;
try {
  browser=await chromium.launch();
  for(const width of [1280,360]){
    const page=await browser.newPage({viewport:{width,height:850}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const click=name=>page.locator('[data-action="'+name+'"]').click();
    const fill=(name,value)=>page.locator('[name="'+name+'"]').fill(value);
    const balance=async text=>{
      await page.locator('.numbers strong').first().filter({hasText:text+' 點'}).waitFor();
      assert.equal((await page.locator('.numbers strong').first().innerText()).trim(),text+' 點');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    };
    await page.goto('http://127.0.0.1:'+server.address().port);
    await click('register');
    await fill('name','測試會員');
    await fill('email','shop'+width+'@example.com');
    await fill('password','test-only-shopping');
    await page.locator('#auth button[type=submit]').click();
    await click('demo');
    await click('compose');
    await fill('item','咖啡豆');
    await fill('price','501');
    assert.match(await page.locator('#estimate').innerText(),/25\.05/);
    await page.locator('#compose button.main').click();
    await page.getByRole('link',{name:'開啟模擬連結'}).click();
    await fill('paid','399');
    await page.locator('[data-id=confirmed]').click();
    await page.locator('dialog').waitFor({state:'hidden'});
    await balance('19.95');
    assert.match(await page.locator('.record').innerText(),/實付 NT\$ 399 · 核准分潤 NT\$ 19\.95/);
    await click('sample');
    await fill('price','200');
    await page.locator('#sample button.main').click();
    await click('task');
    await click('deliver');
    await page.locator('dialog').waitFor({state:'hidden'});
    await balance('9.95');
    await page.getByText('我的需求',{exact:true}).click();
    await click('refund');
    await click('confirm');
    await page.locator('dialog').waitFor({state:'hidden'});
    await balance('-10');
    await page.getByRole('link',{name:'貢獻明細'}).click();
    await page.locator('.delta').first().waitFor();
    assert.deepEqual(await page.locator('.delta').allTextContents(),['-19.95','-10','+19.95']);
    assert.deepEqual(errors,[]);
    console.log(width+' 像素購買、推薦、退貨與對帳通過');
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
}
