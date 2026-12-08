"use strict";


const DEFAULTS = {
  enabled: true,
  killAnimations: true,
  killEffects: true,
  lazyRender: true,
  fastFonts: false,
  hideDecorations: false,
  pauseBackgroundMedia: true,
  throttleTimers: true,
  blockHoverVideos: true,
  classicGoogleMode: false,
  hideGoogleAi: false,
  hideBingAi: false,
  hideBraveAi: false,
  hideDuckDuckGoAi: false
};

let cfg = { ...DEFAULTS };
let active = false;      
let wasTimersPatched = false;
let googleSidebarObserver;
let googleSidebarResizeHandler;


(function earlyAttrs() {
  const r = document.documentElement;
  if (!r) return;

  r.setAttribute("data-lite-anim", "1");
  r.setAttribute("data-lite-fx", "1");
})();



chrome.storage.local.get("lite").then(({ lite }) => {
  if (lite) cfg = { ...DEFAULTS, ...lite };
  active = cfg.enabled;
  applyAttrs();
  enforceClassicGoogleSearch();
  if (active) {
    if (cfg.throttleTimers) patchTimers();
    if (cfg.pauseBackgroundMedia) startMediaWatcher();
    if (cfg.blockHoverVideos) startHoverVideoBlocker();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.lite) return;
  cfg = { ...DEFAULTS, ...(changes.lite.newValue || {}) };
  active = cfg.enabled;
  applyAttrs();
  enforceClassicGoogleSearch();
  if (active) {
    if (cfg.throttleTimers) patchTimers();
    if (cfg.pauseBackgroundMedia) startMediaWatcher();
    if (cfg.blockHoverVideos) startHoverVideoBlocker();
  }
});



function toggleAttr(name, on) {
  const r = document.documentElement;
  if (!r) return;
  if (on && active) r.setAttribute(name, "1");
  else r.removeAttribute(name);
}

function applyAttrs() {
  toggleAttr("data-lite-anim", cfg.killAnimations);
  toggleAttr("data-lite-fx",   cfg.killEffects);
  toggleAttr("data-lite-lazy", cfg.lazyRender);
  toggleAttr("data-lite-font", cfg.fastFonts);
  toggleAttr("data-lite-deco", cfg.hideDecorations);
  toggleAttr("data-lite-pause", cfg.pauseBackgroundMedia);

  const hostname = location.hostname;
  const isGoogle = /(^|\.)google\.[a-z.]+$/i.test(hostname);
  toggleAttr("data-lite-ai-google", (cfg.hideGoogleAi || cfg.classicGoogleMode) && isGoogle);
  toggleAttr("data-lite-google-classic", cfg.classicGoogleMode && isGoogle);
  toggleAttr("data-lite-ai-bing", cfg.hideBingAi && isHost(hostname, "bing.com"));
  toggleAttr("data-lite-ai-brave", cfg.hideBraveAi && isHost(hostname, "search.brave.com"));
  toggleAttr("data-lite-ai-duckduckgo", cfg.hideDuckDuckGoAi && isHost(hostname, "duckduckgo.com"));
  configureGoogleSidebar(isGoogle);
}

function enforceClassicGoogleSearch() {
  if (!active || !cfg.classicGoogleMode || window.top !== window) return;
  if (!/(^|\.)google\.[a-z.]+$/i.test(location.hostname) || location.pathname !== "/search") return;

  const url = new URL(location.href);
  if (!url.searchParams.has("q") || url.searchParams.has("udm") || url.searchParams.has("tbm")) return;

  url.searchParams.set("udm", "14");
  location.replace(url.href);
}

function configureGoogleSidebar(isGoogle) {
  const enabled = active && cfg.classicGoogleMode && isGoogle && window.top === window;
  if (!enabled) {
    if (googleSidebarObserver) {
      googleSidebarObserver.disconnect();
      googleSidebarObserver = undefined;
    }
    if (googleSidebarResizeHandler) {
      window.removeEventListener("resize", googleSidebarResizeHandler);
      googleSidebarResizeHandler = undefined;
    }
    document.querySelectorAll("[data-lite-google-sidebar]").forEach(element => {
      element.removeAttribute("data-lite-google-sidebar");
    });
    return;
  }

  const scanSidebar = () => {
    if (!document.body) return;
    const minHeight = Math.max(300, window.innerHeight * 0.65);
    const labeledElements = document.body.querySelectorAll(
      'nav, aside, [role="navigation"], [aria-label], [title]'
    );

    labeledElements.forEach(element => {
      let candidate = element;
      for (let depth = 0; candidate && candidate !== document.body && depth < 6; depth++) {
        const bounds = candidate.getBoundingClientRect();
        if (bounds.left >= -2 && bounds.left <= 4 &&
            bounds.width >= 40 && bounds.width <= 100 &&
            bounds.height >= minHeight) {
          candidate.setAttribute("data-lite-google-sidebar", "1");
          break;
        }
        candidate = candidate.parentElement;
      }
    });
  };

  if (googleSidebarObserver) {
    scanSidebar();
    return;
  }

  let scanScheduled = false;
  const scheduleScan = () => {
    if (scanScheduled) return;
    scanScheduled = true;
    requestAnimationFrame(() => {
      scanScheduled = false;
      scanSidebar();
    });
  };

  scanSidebar();
  if (!googleSidebarObserver && document.documentElement) {
    googleSidebarObserver = new MutationObserver(scheduleScan);
    googleSidebarObserver.observe(document.documentElement, { childList: true, subtree: true });
    googleSidebarResizeHandler = scheduleScan;
    window.addEventListener("resize", googleSidebarResizeHandler);
  }
}

function isHost(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}



const realSetInterval = window.setInterval;

function patchTimers() {
  if (wasTimersPatched) return;
  wasTimersPatched = true;

  window.setInterval = function(fn, delay, ...args) {
    if (typeof fn !== "function") {
      return realSetInterval(fn, delay, ...args);
    }

    let lastRun = 0;
    return realSetInterval(function() {
      if (active && cfg.throttleTimers && document.hidden) {
        const now = Date.now();
        if (now - lastRun < 5000) return;
        lastRun = now;
      }
      fn.apply(this, args);
    }, delay, ...args);
  };

}


let mediaWatcherStarted = false;

function startMediaWatcher() {
  if (mediaWatcherStarted) return;
  mediaWatcherStarted = true;

  const pauseAll = () => {
    if (!document.hidden || !active || !cfg.pauseBackgroundMedia) return;
    document.querySelectorAll("video, audio").forEach(m => {
      if (!m.paused && !m.ended) {
        try {
          m.pause();
          m._litePaused = true;
        } catch {}
      }
    });

  };


  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      pauseAll();
    }

  }, { passive: true });


  const mediaObs = new MutationObserver((mutations) => {
    if (!document.hidden || !active) return;
    for (const m of mutations) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === "VIDEO" || n.tagName === "AUDIO") {
          try { n.pause(); } catch {}
        } else if (n.querySelector) {
          n.querySelectorAll("video, audio").forEach(v => {
            try { v.pause(); } catch {}
          });
        }
      }
    }
  });


  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (document.body) {
        mediaObs.observe(document.body, { childList: true, subtree: true });
      }
    } else {
      mediaObs.disconnect();
    }
  }, { passive: true });
}



let hoverBlockerStarted = false;

function startHoverVideoBlocker() {
  if (hoverBlockerStarted) return;
  hoverBlockerStarted = true;


  document.addEventListener("mouseover", (e) => {
    if (!active || !cfg.blockHoverVideos) return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;

    const video = target.closest("video") || target.querySelector?.("video");
    if (!video) return;

    if (!(video.autoplay || video.hasAttribute("autoplay")) || !video.muted) return;

    // Это preview/hover-видео — ставим preload=none и пауза
    try {
      if (!video.paused) video.pause();
      video.preload = "none";
      video.removeAttribute("autoplay");
    } catch {}
  }, { passive: true, capture: true });
}



document.addEventListener("visibilitychange", () => {
  if (!active) return;
  if (document.hidden) {

  }
}, { passive: true });