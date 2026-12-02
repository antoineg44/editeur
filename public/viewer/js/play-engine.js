"use strict";

(() => {
  let dependencyPromise = null;
  let initialized = false;
  let active = false;
  let getMusicXmlDocument = () => null;

  function loadScript(source) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = source;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`Impossible de charger ${source}.`));
      document.head.appendChild(script);
    });
  }

  function loadPlaybackDependencies() {
    if (!dependencyPromise) {
      dependencyPromise = (async () => {
        if (!window.ButtonActionList) {
          await loadScript("../src/assets/button-action-list.js");
        }
        if (!window.PlayActions) {
          await loadScript("../src/js/play.js");
        }
        if (!window.ButtonActionList || !window.PlayActions) {
          throw new Error("Le moteur de lecture n’a pas pu être initialisé.");
        }
      })().catch(error => {
        dependencyPromise = null;
        throw error;
      });
    }
    return dependencyPromise;
  }

  function setActive(value) {
    active = value;
    if (!initialized) return;
    if (!active) window.PlayActions.stop();
    window.dispatchEvent(new CustomEvent("viritura:vertical-menu-change", {
      detail: { activity: active ? "play" : "" }
    }));
  }

  async function initialize({ osmd, controlsWindow, readXmlDocument }) {
    getMusicXmlDocument = readXmlDocument;
    window.PartitionClick = Object.freeze({
      getMusicXmlDocument: () => getMusicXmlDocument()
    });
    window.MenuActions = Object.freeze({
      getSelectedMenu: () => active ? "play" : ""
    });
    active = true;
    await loadPlaybackDependencies();
    if (!initialized) {
      window.PlayActions.initialize(osmd, controlsWindow, controlsWindow);
      initialized = true;
    } else setActive(true);
    if (getMusicXmlDocument()) window.PlayActions.onScoreRendered();
  }

  function onScoreLoading() {
    if (initialized) window.PlayActions.onScoreLoading();
  }

  function onScoreRendered() {
    if (initialized && getMusicXmlDocument()) {
      window.PlayActions.onScoreRendered();
    }
  }

  window.ViewerPlayback = Object.freeze({
    initialize,
    onScoreLoading,
    onScoreRendered,
    setActive
  });
})();
