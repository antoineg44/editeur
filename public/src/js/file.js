"use strict";

(() => {
    let updateCurrentMusicXml = null;
    let restoreCurrentMusicXml = null;
    let saveOpenedSourceMusicXml = null;
    let originalMusicXml = null;
    let currentMusicXml = null;
    let openedSourceFileId = null;
    let openedSourceSaveUrl = "";

    function installMenuFilePicker() {
        const scorePicker = document.createElement("input");
        scorePicker.type = "file";
        scorePicker.accept = ".musicxml,.xml,application/vnd.recordare.musicxml+xml,application/xml,text/xml";
        scorePicker.hidden = true;
        document.body.appendChild(scorePicker);

        window.ButtonActionList.add(document, "click", "Choose MusicXML score", event => {
            if (!(event.target instanceof Element)) return;
            if (!event.target.closest('[data-ui^="Open MNX Score"]')) return;
            scorePicker.value = "";
            scorePicker.click();
        });

        scorePicker.addEventListener("change", () => {
            const file = scorePicker.files && scorePicker.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.addEventListener("error", () => {
                console.error("Could not read the selected MusicXML file.", reader.error);
                window.alert("Impossible de lire le fichier MusicXML sélectionné.");
            });
            reader.addEventListener("load", () => {
                if (typeof reader.result !== "string") {
                    window.alert("Le fichier sélectionné n’a pas pu être lu comme texte.");
                    return;
                }

                window.parent.postMessage({
                    channel: "viritura-index-new",
                    type: "open-musicxml",
                    name: file.name,
                    content: reader.result
                }, "*");
            });
            reader.readAsText(file);
        });
    }

    function initialize(dependencies) {
        if (!dependencies) {
            throw new TypeError("FileActions.initialize requires dependencies.");
        }
        let pendingMusicXml = null;
        let isEditorReady = false;
        let renderRequest = 0;
        let currentMusicXmlName = "score.musicxml";
        const scoreElement = document.getElementById("static-score");
        const scorePlaceholder = document.getElementById("static-score-placeholder");
        const scoreContainer = document.getElementById("musicxml-score");
        const osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay(scoreContainer, {
            backend: "svg",
            autoResize: true,
            drawTitle: true,
            drawSubtitle: true,
            drawComposer: true,
            pageFormat: "A4_P",
            pageBackgroundColor: "#FFFFFF",
            drawPartNames: true,
            cursorsOptions: [
                { type: 0, color: "#FF0000", alpha: 0.35, follow: false }
            ]
        });
        window.PartitionClick.initialize(osmd, scoreContainer);
        window.ChordEditActions.initialize(osmd, scoreContainer);
        window.PlayActions.initialize(osmd, dependencies.horizontalMenuWindow);

        const defaultPageMargins = {
            left: osmd.EngravingRules.PageLeftMargin,
            right: osmd.EngravingRules.PageRightMargin,
            top: osmd.EngravingRules.PageTopMargin,
            bottom: osmd.EngravingRules.PageBottomMargin
        };
        const defaultLyricsHeight = osmd.EngravingRules.LyricsHeight;
        const defaultFontFamily = osmd.EngravingRules.DefaultFontFamily;
        const defaultZoom = osmd.Zoom;

        function applyMusicXmlLayoutSettings(xmlDocument) {
            const getChild = (parent, name) =>
                Array.from(parent?.children || []).find(element => element.localName === name);
            const defaults = getChild(xmlDocument.documentElement, "defaults");
            const scaling = getChild(defaults, "scaling");
            const pageLayout = getChild(defaults, "page-layout");
            const pageWidth = Number(getChild(pageLayout, "page-width")?.textContent);
            const pageHeight = Number(getChild(pageLayout, "page-height")?.textContent);
            if (Number.isFinite(pageWidth) && pageWidth > 0 &&
                Number.isFinite(pageHeight) && pageHeight > 0) {
                osmd.setCustomPageFormat(pageWidth, pageHeight);
            } else {
                osmd.setPageFormat("A4_P");
            }

            const pageMargins = Array.from(pageLayout?.children || [])
                .filter(element => element.localName === "page-margins");
            const margins = pageMargins.find(element => element.getAttribute("type") === "both") ||
                pageMargins.find(element => element.getAttribute("type") === "odd") ||
                pageMargins[0];
            const readMargin = (name, fallback) => {
                const value = Number(getChild(margins, name)?.textContent);
                return Number.isFinite(value) && value >= 0 ? value / 10 : fallback;
            };
            const rules = osmd.EngravingRules;
            rules.PageLeftMargin = readMargin("left-margin", defaultPageMargins.left);
            rules.PageRightMargin = readMargin("right-margin", defaultPageMargins.right);
            rules.PageTopMargin = readMargin("top-margin", defaultPageMargins.top);
            rules.PageTopMarginNarrow = rules.PageTopMargin;
            rules.PageBottomMargin = readMargin("bottom-margin", defaultPageMargins.bottom);

            const millimeters = Number(getChild(scaling, "millimeters")?.textContent);
            const tenths = Number(getChild(scaling, "tenths")?.textContent);
            if (Number.isFinite(millimeters) && millimeters > 0 &&
                Number.isFinite(tenths) && tenths > 0) {
                osmd.Zoom = defaultZoom * (millimeters / tenths) / (6.7733 / 40);
            } else {
                osmd.Zoom = defaultZoom;
            }

            const lyricFont = getChild(defaults, "lyric-font");
            const lyricFontFamily = lyricFont?.getAttribute("font-family")?.trim();
            const lyricFontSize = Number(lyricFont?.getAttribute("font-size"));
            osmd.setOptions({
                defaultFontFamily: lyricFontFamily || defaultFontFamily
            });
            rules.LyricsHeight =
                Number.isFinite(lyricFontSize) && lyricFontSize > 0
                    ? lyricFontSize / 5
                    : defaultLyricsHeight;
        }

        function createRenderMusicXmlDocument(xmlDocument) {
            const renderDocument = xmlDocument.cloneNode(true);
            const sourceElements = Array.from(xmlDocument.getElementsByTagName("*"));
            const renderElements = Array.from(renderDocument.getElementsByTagName("*"));
            if (sourceElements.length !== renderElements.length) {
                throw new Error("Could not map the render-only MusicXML copy to its source document.");
            }

            const sourceXmlByRenderElement = new WeakMap();
            renderElements.forEach((element, index) => {
                sourceXmlByRenderElement.set(element, sourceElements[index]);
            });

            for (const note of renderElements.filter(element => element.localName === "note")) {
                let part = note.parentElement;
                while (part && part.localName !== "part") {
                    part = part.parentElement;
                }
                const partId = part?.getAttribute("id");
                if (!partId) continue;

                const childText = name =>
                    Array.from(note.children).find(element => element.localName === name)
                        ?.textContent.trim();
                const staffNumber = childText("staff") || "1";
                const voiceId = childText("voice") || "1";
                for (const lyric of Array.from(note.children).filter(element =>
                    element.localName === "lyric"
                )) {
                    const verseNumber = lyric.getAttribute("number") || "1";
                    if (!window.InstrumentActions.shouldRenderLyrics(
                        partId,
                        staffNumber,
                        voiceId,
                        verseNumber
                    )) {
                        lyric.remove();
                    }
                }
            }

            return { document: renderDocument, sourceXmlByRenderElement };
        }

        function restoreSourceXmlElements(sourceXmlByRenderElement) {
            const measures = osmd.GraphicSheet.measureList.flat(Infinity);
            for (const measure of measures) {
                for (const staffEntry of measure.staffEntries || []) {
                    for (const voiceEntry of staffEntry.graphicalVoiceEntries || []) {
                        for (const graphicalNote of voiceEntry.notes || []) {
                            const sourceNote = graphicalNote.sourceNote;
                            const renderElement = sourceNote?.SourceXmlElement;
                            const sourceElement = renderElement &&
                                sourceXmlByRenderElement.get(renderElement);
                            if (sourceElement) sourceNote.SourceXmlElement = sourceElement;
                        }
                    }
                }
            }
        }

        async function renderMusicXmlDocument(xmlDocument, preserveScrollPosition = false) {
            const request = ++renderRequest;
            const scrollPosition = preserveScrollPosition
                ? { left: scoreElement.scrollLeft, top: scoreElement.scrollTop }
                : null;
            window.PlayActions.onScoreLoading();
            window.SelectionActions.replaceSelectedNotes([]);
            scoreContainer.replaceChildren();
            scoreElement.classList.add("static-score--loaded");
            scorePlaceholder.hidden = true;

            try {
                if (xmlDocument.querySelector("parsererror")) {
                    throw new Error("Le contenu de l’éditeur n’est pas un document XML valide.");
                }
                window.PartitionClick.setMusicXmlDocument(xmlDocument);
                applyMusicXmlLayoutSettings(xmlDocument);
                const renderMusicXml = createRenderMusicXmlDocument(xmlDocument);
                await osmd.load(renderMusicXml.document);
                if (request !== renderRequest) return false;
                const hideEntireScore = window.InstrumentActions.prepareHiddenInstrumentStaves(xmlDocument);
                osmd.render();
                restoreSourceXmlElements(renderMusicXml.sourceXmlByRenderElement);
                window.InstrumentActions.applyHiddenVoiceVisibility();
                window.SelectionActions.refreshVoiceHighlight();
                window.PlayActions.onScoreRendered();
                if (hideEntireScore) {
                    for (const svg of scoreContainer.querySelectorAll("svg")) {
                        svg.style.visibility = "hidden";
                    }
                }
                dependencies.updateEngravePageSettings?.();
                if (scrollPosition) {
                    scoreElement.scrollLeft = scrollPosition.left;
                    scoreElement.scrollTop = scrollPosition.top;
                }
                return true;
            } catch (error) {
                if (request !== renderRequest) return false;
                console.error("Could not render the MusicXML score.", error);
                scoreContainer.replaceChildren();
                scoreElement.classList.remove("static-score--loaded");
                scorePlaceholder.textContent = "Impossible d’afficher cette partition.";
                scorePlaceholder.hidden = false;
                dependencies.updateEngravePageSettings?.();
                return false;
            }
        }

        function renderMusicXml(content, historyDescription = null) {
            const xmlDocument = new DOMParser().parseFromString(content, "application/xml");
            if (historyDescription && !xmlDocument.querySelector("parsererror")) {
                window.HistoryActions.recordChange(historyDescription, content);
            }
            return renderMusicXmlDocument(xmlDocument);
        }

        async function applyMusicXmlDocument(xmlDocument, content, description) {
            currentMusicXml = content;
            if (description) window.HistoryActions.recordChange(description, content);
            if (isEditorReady) {
                dependencies.editorWindow.postMessage({
                    channel: "viritura-editor",
                    type: "update-musicxml",
                    name: currentMusicXmlName,
                    content
                }, "*");
            } else {
                pendingMusicXml = { name: currentMusicXmlName, content };
            }

            return renderMusicXmlDocument(xmlDocument, true);
        }

        function updateMusicXmlDocument(xmlDocument, description) {
            const content = new XMLSerializer().serializeToString(xmlDocument);
            return applyMusicXmlDocument(xmlDocument, content, description);
        }

        function restoreMusicXmlDocument(content) {
            const xmlDocument = new DOMParser().parseFromString(content, "application/xml");
            if (xmlDocument.querySelector("parsererror")) {
                throw new Error("The selected history entry is not valid MusicXML.");
            }
            window.InstrumentActions.updateSetupInstrumentData(xmlDocument);
            return applyMusicXmlDocument(xmlDocument, content, null);
        }

        updateCurrentMusicXml = updateMusicXmlDocument;
        restoreCurrentMusicXml = restoreMusicXmlDocument;
        window.InstrumentActions.initialize({
            updateMusicXml: updateMusicXmlDocument,
            updateSetupInstruments: dependencies.updateSetupInstruments,
            getCurrentMusicXmlDocument: () => window.PartitionClick.getMusicXmlDocument(),
            renderMusicXmlDocument,
            osmd
        });

        function deliverPendingMusicXml() {
            if (!pendingMusicXml || !isEditorReady) return;

            dependencies.editorWindow.postMessage({
                channel: "viritura-editor",
                type: "load-musicxml",
                name: pendingMusicXml.name,
                content: pendingMusicXml.content
            }, "*");
            pendingMusicXml = null;
        }

        function openMusicXmlInEditor(event, message) {
            currentMusicXmlName = message.name;
            originalMusicXml = message.content;
            const xmlDocument = new DOMParser().parseFromString(message.content, "application/xml");
            let content = message.content;
            if (!xmlDocument.querySelector("parsererror")) {
                window.InstrumentActions.resetHiddenVoiceVisibility();
                window.ConfigFileActions.prepareScoreCredits(xmlDocument);
                content = new XMLSerializer().serializeToString(xmlDocument);
                window.InstrumentActions.updateSetupInstrumentData(xmlDocument);
            }
            currentMusicXml = content;
            pendingMusicXml = { name: message.name, content };
            window.HistoryActions.startSession(message.name, content);
            dependencies.selectEditActivity();
            dependencies.syncMenuActivity();
            renderMusicXml(content);
            deliverPendingMusicXml();
        }

        function markEditorFrameReady() {
            isEditorReady = true;
            deliverPendingMusicXml();
        }

        function refreshMusicXml(event, message) {
            currentMusicXml = message.content;
            renderMusicXml(message.content, "Edited MusicXML");
        }

        function recordEditorChange(event, message) {
            currentMusicXml = message.content;
            const xmlDocument = new DOMParser().parseFromString(message.content, "application/xml");
            if (xmlDocument.querySelector("parsererror")) return;
            window.HistoryActions.recordChange("Edited MusicXML", message.content);
        }

        function recordEditorDraft(event, message) {
            currentMusicXml = message.content;
        }

        window.ButtonActionList.addMessages(window, "viritura-index-new", [
            {
                message: "open-musicxml",
                source: dependencies.fileMenuWindow,
                types: { name: "string", content: "string" },
                handler: "openMusicXmlInEditor"
            },
            {
                message: "editor-ready",
                source: dependencies.editorWindow,
                handler: "markEditorFrameReady"
            },
            {
                message: "refresh-musicxml",
                source: dependencies.editorWindow,
                types: { content: "string" },
                handler: "refreshMusicXml"
            },
            {
                message: "musicxml-changed",
                source: dependencies.editorWindow,
                types: { content: "string" },
                handler: "recordEditorChange"
            },
            {
                message: "musicxml-draft-changed",
                source: dependencies.editorWindow,
                types: { content: "string" },
                handler: "recordEditorDraft"
            }
        ], {
            openMusicXmlInEditor,
            markEditorFrameReady,
            refreshMusicXml,
            recordEditorChange,
            recordEditorDraft
        });

        async function saveOpenedMusicXml() {
            console.log("[file] saveOpenedMusicXml called", {
                fileId: openedSourceFileId,
                saveUrl: openedSourceSaveUrl,
                contentPresent: typeof currentMusicXml === "string",
                contentLength: typeof currentMusicXml === "string" ? currentMusicXml.length : 0
            });
            if (!openedSourceFileId || !openedSourceSaveUrl) {
                window.alert("Ce MusicXML n’a pas été ouvert depuis la bibliothèque. Utilisez plutôt Enregistrer sous.");
                return false;
            }
            if (typeof currentMusicXml !== "string" || currentMusicXml === "") {
                window.alert("Aucun contenu MusicXML disponible à enregistrer.");
                return false;
            }

            try {
                const body = new FormData();
                body.append("action", "musicxml_save");
                body.append("id", String(openedSourceFileId));
                body.append("content", currentMusicXml);

                console.log("[file] POST musicxml_save", {
                    url: openedSourceSaveUrl,
                    fileId: openedSourceFileId,
                    contentLength: currentMusicXml.length
                });
                const response = await fetch(openedSourceSaveUrl, {
                    method: "POST",
                    body,
                    credentials: "include"
                });
                console.log("[file] POST response", {
                    status: response.status,
                    statusText: response.statusText,
                    type: response.type,
                    redirected: response.redirected,
                    url: response.url
                });
                const payload = await response.json().catch((error) => {
                    console.error("[file] Could not parse JSON save response", error);
                    return null;
                });
                console.log("[file] POST payload", payload);
                if (!response.ok || !payload?.success) {
                    throw new Error(payload?.message || `HTTP ${response.status}`);
                }

                originalMusicXml = currentMusicXml;
                window.alert("Fichier MusicXML enregistré.");
                return true;
            } catch (error) {
                console.error("Could not save the original MusicXML file.", error);
                window.alert(`Impossible d’enregistrer le fichier MusicXML : ${error.message}`);
                return false;
            }
        }

        async function loadMusicXmlFromUrl() {
            const params = new URLSearchParams(window.location.search);
            const lien = params.get("lien")?.trim();
            if (!lien) return;

            const fileId = Number(params.get("file_id") || "");
            openedSourceFileId = Number.isInteger(fileId) && fileId > 0 ? fileId : null;
            openedSourceSaveUrl = params.get("save_url")?.trim() || "";
            console.log("[file] Remote source parameters", {
                lien,
                fileId: openedSourceFileId,
                saveUrl: openedSourceSaveUrl,
                name: params.get("name")
            });

            try {
                let response;
                if (openedSourceFileId !== null && openedSourceSaveUrl) {
                    const proxyUrl = new URL(openedSourceSaveUrl, window.location.href);
                    proxyUrl.searchParams.set("action", "musicxml_load");
                    proxyUrl.searchParams.set("id", String(openedSourceFileId));
                    response = await fetch(proxyUrl, { credentials: "include" });
                } else {
                    response = await fetch(lien, { credentials: "omit" });
                }
                
                if (!response.ok) {
                    throw new Error(`Impossible de charger le fichier MusicXML (HTTP ${response.status}).`);
                }
                const content = await response.text();
                if (!content.trim()) {
                    throw new Error("Le fichier MusicXML distant est vide.");
                }
                const name = params.get("name")?.trim() || lien.split("/").pop() || "score.musicxml";
                openMusicXmlInEditor(null, { name, content });
            } catch (error) {
                console.error("Could not load the MusicXML file from the URL.", error);
                window.alert(`Impossible de charger le fichier MusicXML : ${error.message}`);
            }
        }

        saveOpenedSourceMusicXml = saveOpenedMusicXml;
        loadMusicXmlFromUrl();
    }

    window.FileActions = Object.freeze({
        initialize,
        updateMusicXml(xmlDocument, description) {
            if (!xmlDocument || typeof xmlDocument.querySelector !== "function") {
                throw new TypeError("FileActions.updateMusicXml requires an XML document.");
            }
            if (!updateCurrentMusicXml) {
                throw new Error("FileActions must be initialized before updating MusicXML.");
            }
            return updateCurrentMusicXml(xmlDocument, description);
        },
        addInstrument(name, defaults) {
            return window.InstrumentActions.addInstrument(name, defaults);
        },
        deleteInstrument(name) {
            return window.InstrumentActions.deleteInstrument(name);
        },
        reorderInstruments(orderedNames) {
            return window.InstrumentActions.reorderInstruments(orderedNames);
        },
        getInstrumentConfiguration(name) {
            return window.InstrumentActions.getInstrumentConfiguration(name);
        },
        updateInstrumentConfiguration(name, configuration) {
            return window.InstrumentActions.updateInstrumentConfiguration(name, configuration);
        },
        setVoiceVisibility(partId, staffNumber, voiceId, hidden) {
            return window.InstrumentActions.setVoiceVisibility(
                partId,
                staffNumber,
                voiceId,
                hidden
            );
        },
        setVoiceLyricsVisibility(partId, staffNumber, voiceId, visibility) {
            return window.InstrumentActions.setVoiceLyricsVisibility(
                partId,
                staffNumber,
                voiceId,
                visibility
            );
        },
        saveOpenedMusicXml() {
            if (!saveOpenedSourceMusicXml) {
                throw new Error("FileActions must be initialized before saving.");
            }
            return saveOpenedSourceMusicXml();
        },
        restoreMusicXml(content) {
            if (typeof content !== "string") {
                throw new TypeError("FileActions.restoreMusicXml requires MusicXML text.");
            }
            if (!restoreCurrentMusicXml) {
                throw new Error("FileActions must be initialized before restoring MusicXML.");
            }
            return restoreCurrentMusicXml(content);
        },
        getReviewContent() {
            if (originalMusicXml === null || currentMusicXml === null) return null;
            return {
                original: originalMusicXml,
                current: currentMusicXml
            };
        }
    });

    if (window.parent !== window &&
        document.querySelector('[data-ui^="Open MNX Score"]')) {
        installMenuFilePicker();
    }
})();
