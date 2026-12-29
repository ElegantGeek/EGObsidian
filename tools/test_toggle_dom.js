#!/usr/bin/env node
/* EGObsidian ui.toggle DOM 回归测试（无外部依赖）：
 * 从 js/eg_obsidian_inject.js 提取真实 toggle 函数，用最小 DOM stub 验证：
 * - 初始 true/false 同步 label.classList('is-enabled')、input.checked 与 aria-checked；
 * - label 点击（原生 input change）只触发一次回调且 UI 与状态一致；
 * - Space/Enter 键盘切换可用、preventDefault、按键 repeat 不重复触发。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const jsPath = process.argv[2] || path.join(__dirname, '..', 'js', 'eg_obsidian_inject.js');
const src = fs.readFileSync(jsPath, 'utf8');
const start = src.indexOf('    toggle: function (checked, onChange, locked) {');
const end = src.indexOf('\n    textInput: function', start);
if (start < 0 || end < 0) {
  console.error('FAIL extract_toggle: 未找到 ui.toggle 源码');
  process.exit(1);
}
const block = src.slice(start, end).trim();

class ClassList {
  constructor(node) { this.node = node; this.set = new Set(); }
  _sync() { this.node._className = Array.from(this.set).join(' '); }
  add(c) { this.set.add(c); this._sync(); }
  remove(c) { this.set.delete(c); this._sync(); }
  contains(c) { return this.set.has(c); }
  setFromString(v) { this.set = new Set(String(v || '').split(/\s+/).filter(Boolean)); this._sync(); }
}

class El {
  constructor(tag, cls) {
    this.tagName = String(tag || '').toUpperCase();
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.checked = false;
    this._className = '';
    this.classList = new ClassList(this);
    this.className = cls || '';
  }
  get className() { return this._className; }
  set className(v) { this.classList.setFromString(v); }
  setAttribute(k, v) { this.attrs[String(k)] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  appendChild(child) { this.children.push(child); child.parentNode = this; return child; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  dispatch(type, event) {
    const e = event || {};
    if (typeof e.preventDefault !== 'function') e.preventDefault = function () { e.defaultPrevented = true; };
    (this.listeners[type] || []).forEach(fn => fn(e));
    return e;
  }
  // 模拟点击 label：浏览器默认激活内部 checkbox 并触发 change。
  click() {
    const input = this.children.find(c => c.tagName === 'INPUT');
    if (!input) return;
    input.checked = !input.checked;
    input.dispatch('change', { type: 'change' });
  }
  keydown(key, repeat) {
    const e = { type: 'keydown', key: key, repeat: !!repeat, defaultPrevented: false };
    return this.dispatch('keydown', e);
  }
}

function el(tag, cls, text, attrs) {
  const node = new El(tag, cls);
  if (attrs) Object.keys(attrs).forEach(k => node.setAttribute(k, attrs[k]));
  return node;
}

let toggle;
try {
  const factory = new Function('el', 'return {' + block + '};');
  toggle = factory(el).toggle;
} catch (e) {
  console.error('FAIL compile_toggle: ' + e.message);
  process.exit(1);
}
if (typeof toggle !== 'function') {
  console.error('FAIL compile_toggle: toggle 不是函数');
  process.exit(1);
}

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log('PASS ' + name);
  else { console.log('FAIL ' + name + (detail ? ': ' + detail : '')); failures++; }
}

// 1. 初始 true
{
  let calls = [];
  const label = toggle(true, v => calls.push(v));
  const input = label.children[0];
  check('initial_true_class', label.classList.contains('is-enabled'), label.className);
  check('initial_true_input', input.checked === true);
  check('initial_true_aria', label.getAttribute('aria-checked') === 'true');
  check('keyboard_focusable', label.getAttribute('tabindex') === '0' && input.getAttribute('tabindex') === '-1');
  check('role_switch', label.getAttribute('role') === 'switch');
  // 点击（true -> false）一次只触发一次回调
  label.click();
  check('click_true_to_false_class', !label.classList.contains('is-enabled'), label.className);
  check('click_true_to_false_input', input.checked === false);
  check('click_true_to_false_aria', label.getAttribute('aria-checked') === 'false');
  check('click_true_to_false_callback_once', calls.length === 1 && calls[0] === false, JSON.stringify(calls));
  // 再点击（false -> true）
  label.click();
  check('click_false_to_true_class', label.classList.contains('is-enabled'), label.className);
  check('click_false_to_true_callback', calls.length === 2 && calls[1] === true, JSON.stringify(calls));
}

// 2. 初始 false + 键盘切换 + repeat 不重复触发
{
  let calls = [];
  const label = toggle(false, v => calls.push(v));
  const input = label.children[0];
  check('initial_false_class', !label.classList.contains('is-enabled'), label.className);
  check('initial_false_input', input.checked === false);
  check('initial_false_aria', label.getAttribute('aria-checked') === 'false');
  const ev = label.keydown(' ');
  check('space_prevent_default', ev.defaultPrevented === true);
  check('space_false_to_true_class', label.classList.contains('is-enabled'), label.className);
  check('space_false_to_true_input', input.checked === true);
  check('space_false_to_true_callback_once', calls.length === 1 && calls[0] === true, JSON.stringify(calls));
  const repeatEv = label.keydown(' ', true);
  check('space_repeat_no_toggle', calls.length === 1 && input.checked === true && !repeatEv.defaultPrevented, JSON.stringify(calls));
  label.keydown('Enter');
  check('enter_true_to_false_class', !label.classList.contains('is-enabled'), label.className);
  check('enter_true_to_false_callback', calls.length === 2 && calls[1] === false, JSON.stringify(calls));
}

// 3. 锁定开关（127.0.0.1 回环不可关闭）
{
  let calls = [];
  const label = toggle(true, v => calls.push(v), true);
  const input = label.children[0];
  check('locked_class', label.classList.contains('is-locked'), label.className);
  check('locked_on_highlight_class', label.classList.contains('is-locked-on') && label.classList.contains('is-enabled'), label.className);
  check('locked_aria_disabled', label.getAttribute('aria-disabled') === 'true');
  check('locked_tabindex', label.getAttribute('tabindex') === '-1');
  check('locked_input_disabled', input.disabled === true);
  label.click();
  check('locked_cannot_turn_off', label.classList.contains('is-enabled') && input.checked === true && calls.length === 0, JSON.stringify(calls));
  label.keydown(' ');
  check('locked_keyboard_ignored', label.classList.contains('is-enabled') && calls.length === 0);
}

if (failures) {
  console.error('TOGGLE DOM TEST FAILED: ' + failures);
  process.exit(1);
}
console.log('ALL PASS');
