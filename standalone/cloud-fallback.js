(function () {
  "use strict";

  var reasonEl = document.getElementById("reason");
  var statusEl = document.getElementById("status");
  var retryButton = document.getElementById("retry");
  var mirrorsButton = document.getElementById("mirrors");
  var localButton = document.getElementById("local");

  function bridge() {
    var desktop = window.yanfieldDesktop;
    return desktop && desktop.cloud ? desktop.cloud : null;
  }

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text || "";
  }

  function readReason() {
    try {
      return new URLSearchParams(window.location.search).get("reason") || "";
    } catch (error) {
      return "";
    }
  }

  var reason = readReason();
  if (reasonEl) reasonEl.textContent = reason || "没有拿到具体原因，请点击「重试连接」。";

  function invoke(button, method, pendingText, doneText) {
    var api = bridge();
    if (!api || typeof api[method] !== "function") {
      setStatus("当前窗口没有桌面桥接，请在易书桌面客户端里操作。");
      return;
    }
    button.disabled = true;
    setStatus(pendingText);
    api[method]()
      .then(function (result) {
        if (result && result.ok) setStatus(doneText);
        else setStatus((result && (result.error || result.reason)) || "操作没有成功，请稍后再试。");
      })
      .catch(function () {
        setStatus("操作没有成功，请稍后再试。");
      })
      .then(function () {
        button.disabled = false;
      });
  }

  if (retryButton) {
    retryButton.addEventListener("click", function () {
      invoke(retryButton, "retryConnection", "正在重试连接云端中枢…", "连接成功，正在切换到云端中枢…");
    });
  }
  if (mirrorsButton) {
    mirrorsButton.addEventListener("click", function () {
      invoke(mirrorsButton, "openMirrorDirectory", "正在打开本地镜像目录…", "已在系统文件管理器里打开镜像目录。");
    });
  }
  if (localButton) {
    localButton.addEventListener("click", function () {
      invoke(localButton, "switchToLocal", "正在切回本机离线模式…", "已切回本机离线模式，正在加载本机书稿…");
    });
  }
})();
