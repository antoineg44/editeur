"use strict";

(() => {
  function createController({ scoreElement, dialogFrame, readXmlDocument }) {
    function getVisibleScoreSvgs() {
      return Array.from(scoreElement.querySelectorAll("svg"))
        .filter(svg => svg.style.visibility !== "hidden");
    }

    function postScoreState() {
      const visibleSvgs = getVisibleScoreSvgs();
      dialogFrame.contentWindow.postMessage({
        type: "publish-score-state",
        available: Boolean(readXmlDocument()) && visibleSvgs.length > 0,
        pageCount: visibleSvgs.length
      }, "*");
    }

    function postExportStatus(state, message) {
      dialogFrame.contentWindow.postMessage({
        type: "publish-export-status",
        state,
        message
      }, "*");
    }

    function exportPdf(sourceWindow) {
      const printWindow = sourceWindow.__viewerPdfExportWindow;
      if (!printWindow || printWindow.closed) {
        postExportStatus("error", "Impossible d’ouvrir la fenêtre d’impression. Autorisez les fenêtres contextuelles puis réessayez.");
        return;
      }

      const scoreSvgs = getVisibleScoreSvgs();
      if (!readXmlDocument() || scoreSvgs.length === 0) {
        postExportStatus("error", "Ouvrez une partition avec des éléments visibles avant l’export.");
        printWindow.close();
        return;
      }

      try {
        const printDocument = printWindow.document;
        printDocument.open();
        printDocument.write(
          "<!doctype html><html lang=\"fr\"><head><meta charset=\"UTF-8\">" +
          "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">" +
          "<title>Partition</title></head><body><main id=\"score\"></main></body></html>"
        );
        printDocument.close();

        const stylesheet = printDocument.createElement("link");
        stylesheet.rel = "stylesheet";
        stylesheet.href = new URL("../src/assets/notation.css", window.location.href).href;
        stylesheet.addEventListener("load", () => {
          const printStyles = printDocument.createElement("style");
          printStyles.textContent =
            "@page{size:A4 portrait;margin:0}" +
            "html,body{margin:0;padding:0;background:#fff}" +
            "#score{width:210mm;margin:0 auto}" +
            "#score svg{display:block;width:210mm;height:auto;max-width:none;" +
            "margin:0;background:#fff;break-after:page;page-break-after:always}" +
            "#score svg:last-child{break-after:auto;page-break-after:auto}";
          printDocument.head.appendChild(printStyles);
          const score = printDocument.getElementById("score");
          scoreSvgs.forEach(svg => score.appendChild(svg.cloneNode(true)));

          printWindow.addEventListener("afterprint", () => printWindow.close(), { once: true });
          printDocument.fonts.ready.then(() => {
            postExportStatus("success", "La fenêtre d’impression est prête. Choisissez « Enregistrer au format PDF ».");
            printWindow.print();
          }).catch(error => {
            console.error("Could not load notation fonts for the PDF print view.", error);
            postExportStatus("error", "Impossible de charger les polices de notation pour l’impression.");
            printWindow.close();
          });
        }, { once: true });
        stylesheet.addEventListener("error", () => {
          console.error("Could not load the notation stylesheet for the PDF print view.");
          postExportStatus("error", "Impossible de charger les styles de notation pour l’impression.");
          printWindow.close();
        }, { once: true });
        printDocument.head.appendChild(stylesheet);
      } catch (error) {
        console.error("Could not prepare the PDF print view.", error);
        postExportStatus("error", "Impossible de préparer la fenêtre d’impression.");
        printWindow.close();
      }
    }

    return Object.freeze({ postScoreState, exportPdf });
  }

  window.ViewerPublish = Object.freeze({ createController });
})();
