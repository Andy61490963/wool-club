import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authPage, googleAccount, googleMessage } from '../public/views.js';

test('登入與註冊只有啟用時才提供 Google 入口，保留原有信箱表單', () => {
  for (const mode of ['login','register']) {
    assert.doesNotMatch(authPage(mode), /Google|\/auth\/google/);
    const html = authPage(mode, '', '', true);
    assert.match(html, /href="\/auth\/google\/start"/);
    assert.match(html, /使用 Google 帳戶登入/);
    assert.match(html, /name="email"/);
    assert.match(html, /name="password"/);
    assert.doesNotMatch(html, /<script|onclick=|\?link=1/);
  }
});

test('會員帳戶只對尚未連結的會員提供綁定入口', () => {
  assert.equal(googleAccount(false, false), '');
  assert.match(googleAccount(true, false), /href="\/auth\/google\/start\?link=1"/);
  const linked = googleAccount(true, true);
  assert.match(linked, /已連結 Google 帳戶/);
  assert.doesNotMatch(linked, /href=/);
});

test('連結成功須由會員狀態證實，導回提示只使用固定文字', () => {
  assert.match(googleMessage('#/google/linked', true), /已連結/);
  assert.doesNotMatch(googleMessage('#/google/linked', false), /已連結/);
  const fallback = googleMessage('#/google/error/unknown', false);
  for (const code of ['cancelled','existing','mismatch','conflict','unverified','expired','unavailable']) {
    assert.notEqual(googleMessage('#/google/error/' + code, false), fallback);
  }
  assert.equal(googleMessage('#/google/error/<b>測試</b>', true), fallback);
  assert.equal(googleMessage('#/google/error/constructor', false), fallback);
});

test('忘記密碼和重設信件流程不插入 Google 登入按鈕', () => {
  for (const mode of ['forgot','sent','reset','invalid']) {
    const page = authPage(mode, 'test@example.com', 'email', true);
    assert.doesNotMatch(page, /\/auth\/google/);
    assert.match(page, /返回登入/);
  }
  assert.match(authPage('changed', '', '', true), /密碼已更新/);
});
