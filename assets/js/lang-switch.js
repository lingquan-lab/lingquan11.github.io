/*
 * 中英双语切换（双语改造 2026-12）：
 * - 每页右上角（顶栏）放一个语言切换入口；找不到顶栏容器时退化为右下角悬浮按钮。
 * - 映射规则：英文版 URL = 中文版 URL 前加 /en（文章、首页、项目、关于一一对应）；
 *   没有英文版的页面（标签、分类、归档、实验台）切到对方语言的首页。
 * - 默认英文：首次访问（localStorage 无 zq-lang）打开根路径时跳到 /en/；
 *   在切换入口点过之后按读者选择记住，不再自动跳。
 * - 英文页（/en/...）在客户端同步本地化 Chirpy 左侧边栏与页脚署名，使首页/项目/关于导航保持在 /en/ 内。
 */
(function () {
  'use strict';

  var PREF = 'zq-lang';
  var path = window.location.pathname;

  function isEn(p) {
    return p === '/en' || p === '/en/' || p.indexOf('/en/') === 0;
  }

  function counterpart(p) {
    if (isEn(p)) {
      var zh = p.replace(/^\/en\//, '/');
      return zh === '' ? '/' : zh;
    }
    if (p === '/') return '/en/';
    var known =
      p === '/about/' ||
      p === '/projects/' ||
      /^\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/$/.test(p);
    return known ? '/en' + p : '/en/';
  }

  // 访问英文页时记住偏好为英文（直接点链接进来的读者，下次从根路径进也落英文）
  try {
    if (isEn(path) && !localStorage.getItem(PREF)) {
      localStorage.setItem(PREF, 'en');
    }
  } catch (e) {}

  // 默认英文：只在根路径、无已存偏好时跳一次
  try {
    if (path === '/' && !localStorage.getItem(PREF)) {
      localStorage.setItem(PREF, 'en');
      window.location.replace('/en/');
      return;
    }
    if (path === '/' && localStorage.getItem(PREF) === 'en') {
      window.location.replace('/en/');
      return;
    }
  } catch (e) {}

  function localizeEnChrome() {
    if (!isEn(path)) return;
    var titleLink = document.querySelector('#sidebar .site-title a');
    if (titleLink) {
      titleLink.textContent = 'Lingquan · Engineering Notes';
      titleLink.setAttribute('href', '/en/');
    }
    var avatarLink = document.querySelector('#sidebar #avatar');
    if (avatarLink) {
      avatarLink.setAttribute('href', '/en/');
    }
    var subtitle = document.querySelector('#sidebar .site-subtitle');
    if (subtitle) {
      subtitle.textContent = 'AI Infra, CUDA & Performance Engineering Notes';
    }
    var navMap = {
      '/': { href: '/en/', label: 'HOME' },
      '/projects/': { href: '/en/projects/', label: 'PROJECTS' },
      '/about/': { href: '/en/about/', label: 'ABOUT' },
      '/categories/': { href: '/categories/', label: 'CATEGORIES' },
      '/tags/': { href: '/tags/', label: 'TAGS' },
      '/archives/': { href: '/archives/', label: 'ARCHIVES' }
    };
    var navLinks = document.querySelectorAll('#sidebar ul.nav a.nav-link');
    Array.prototype.forEach.call(navLinks, function (link) {
      var href = link.getAttribute('href');
      var cfg = navMap[href];
      if (!cfg) return;
      link.setAttribute('href', cfg.href);
      var span = link.querySelector('span');
      if (span) span.textContent = cfg.label;
      if (path === cfg.href) {
        var li = link.closest('.nav-item');
        if (li) li.classList.add('active');
      }
    });
    var footerLinks = document.querySelectorAll('footer a');
    Array.prototype.forEach.call(footerLinks, function (fa) {
      if ((fa.textContent || '').trim() === '颜俊臣') {
        fa.textContent = 'Junchen Yan';
      }
    });
  }

  function addToggle() {
    var en = isEn(path);
    localizeEnChrome();
    var a = document.createElement('a');
    a.id = 'zq-lang-toggle';
    a.href = counterpart(path);
    a.lang = en ? 'zh-CN' : 'en';
    a.textContent = en ? '中文' : 'EN';
    a.setAttribute('aria-label', en ? 'Switch to Chinese (切换到中文版)' : '切换到英文版 (Switch to English)');
    a.addEventListener('click', function () {
      try {
        localStorage.setItem(PREF, en ? 'zh' : 'en');
      } catch (e) {}
    });

    var host =
      document.querySelector('#topbar .topbar-right') ||
      document.querySelector('.topbar-right') ||
      document.querySelector('#topbar');
    if (host) {
      a.className = 'zq-lang-toggle-inbar';
      host.appendChild(a);
    } else {
      a.className = 'zq-lang-toggle-float';
      document.body.appendChild(a);
    }
  }

  var style = document.createElement('style');
  style.textContent =
    '#zq-lang-toggle{font-weight:600;text-decoration:none;cursor:pointer}' +
    '.zq-lang-toggle-inbar{display:inline-flex;align-items:center;margin-left:.6rem;padding:.15rem .55rem;' +
    'border:1px solid var(--link-color,#76b900);border-radius:1rem;color:var(--link-color,#76b900)!important;font-size:.85rem}' +
    '.zq-lang-toggle-float{position:fixed;right:1rem;bottom:5.5rem;z-index:1050;padding:.35rem .8rem;' +
    'border:1px solid #76b900;border-radius:1rem;background:var(--card-bg,#1b1b1e);color:#76b900!important;' +
    'font-size:.9rem;box-shadow:0 2px 10px rgba(0,0,0,.35)}';
  document.head.appendChild(style);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', addToggle);
  } else {
    addToggle();
  }
})();
