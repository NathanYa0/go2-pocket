import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const { outputFiles } = await build({entryPoints:['src/ui/components/standing-warning.ts'],bundle:true,format:'iife',globalName:'standingUI',write:false});
const browser = await chromium.launch({headless:true});
try {
  const page = await browser.newPage({viewport:{width:393,height:852}});
  await page.setContent('<dialog class="program-panel"><h2>Run program</h2></dialog>');
  await page.addScriptTag({content:outputFiles[0].text});
  await page.evaluate(() => {
    document.querySelector('dialog').showModal();
    window.stops = 0;
    window.clearNotice = standingUI.showStandingWarning('Standing assumed after 3 seconds — not confirmed by the robot.', () => window.stops++);
  });
  const warning = page.locator('dialog [data-standing-warning]');
  assert.equal(await warning.isVisible(), true);
  assert.equal(await warning.evaluate(el=>getComputedStyle(el).backgroundColor), 'rgb(180, 35, 24)');
  assert.match(await warning.textContent(), /Standing assumed/);
  await warning.getByRole('button',{name:'Stop',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.stops), 1);
  await page.evaluate(()=>window.clearNotice());
  assert.equal(await warning.count(), 0);
  await page.evaluate(() => {
    document.querySelector('dialog').close();
    window.clearNotice = standingUI.showStandingWarning('Standing not confirmed. Continuing after 3 seconds.',()=>{});
  });
  assert.equal(await page.locator('body > [data-standing-warning]').isVisible(), true);
  console.log('PASS: red warning visible in phone-sized modal and main screen; Stop callback and cleanup work. No robot requests.');
} finally { await browser.close(); }
