"use strict";

(() => {
    const clefs = new Map([
        ["Treble", { sign: "G", line: "2", octaveChange: 0 }],
        ["Alto", { sign: "C", line: "3", octaveChange: 0 }],
        ["Tenor", { sign: "C", line: "4", octaveChange: 0 }],
        ["Bass", { sign: "F", line: "4", octaveChange: 0 }],
        ["Percussion", { sign: "percussion", line: "3", octaveChange: 0 }],
        ["Treble 8vb", { sign: "G", line: "2", octaveChange: -1 }],
        ["Treble 15mb", { sign: "G", line: "2", octaveChange: -2 }],
        ["Treble 8va", { sign: "G", line: "2", octaveChange: 1 }],
        ["Treble 15ma", { sign: "G", line: "2", octaveChange: 2 }],
        ["Bass 8vb", { sign: "F", line: "4", octaveChange: -1 }],
        ["Bass 15mb", { sign: "F", line: "4", octaveChange: -2 }],
        ["Bass 8va", { sign: "F", line: "4", octaveChange: 1 }],
        ["Bass 15ma", { sign: "F", line: "4", octaveChange: 2 }],
        ["Alto 8vb", { sign: "C", line: "3", octaveChange: -1 }]
    ]);
    let writeFrameWindow = null;
    let scoreContainer = null;
    let activeClefName = null;
    let previousCursor = "";
    let isInitialized = false;

    function getChildren(element, localName) {
        return Array.from(element?.children || [])
            .filter(child => child.localName === localName);
    }

    function createMusicXmlElement(xmlDocument, localName) {
        return xmlDocument.createElementNS(xmlDocument.documentElement.namespaceURI, localName);
    }

    function appendTextElement(xmlDocument, parent, localName, text) {
        const element = createMusicXmlElement(xmlDocument, localName);
        element.textContent = String(text);
        parent.appendChild(element);
        return element;
    }

    function getPartMeasure(xmlDocument, result) {
        const measureIndex = result.measureIndex;
        const partIndex = result.partIndex;
        if (!Number.isInteger(measureIndex) || measureIndex < 0 ||
            !Number.isInteger(partIndex) || partIndex < 0) {
            return null;
        }

        const clickedMeasure = result.musicXmlMeasureElements?.[partIndex];
        if (clickedMeasure?.localName === "measure") return clickedMeasure;

        const root = xmlDocument.documentElement;
        if (root.localName === "score-partwise") {
            const part = getChildren(root, "part")[partIndex];
            return getChildren(part, "measure")[measureIndex] || null;
        }
        if (root.localName === "score-timewise") {
            const measure = getChildren(root, "measure")[measureIndex];
            return getChildren(measure, "part")[partIndex] || null;
        }
        return null;
    }

    function getClefStaffNumber(clef) {
        return Number(clef.getAttribute("number") || "1");
    }

    function createClefElement(xmlDocument, staffNumber, clefSettings) {
        const clef = createMusicXmlElement(xmlDocument, "clef");
        if (staffNumber !== 1) clef.setAttribute("number", String(staffNumber));
        appendTextElement(xmlDocument, clef, "sign", clefSettings.sign);
        appendTextElement(xmlDocument, clef, "line", clefSettings.line);
        if (clefSettings.octaveChange) {
            appendTextElement(
                xmlDocument,
                clef,
                "clef-octave-change",
                clefSettings.octaveChange
            );
        }
        return clef;
    }

    function insertClefIntoAttributes(attributes, clef) {
        const children = Array.from(attributes.children);
        const lastClefIndex = children.reduce(
            (lastIndex, child, index) => child.localName === "clef" ? index : lastIndex,
            -1
        );
        const insertBefore = lastClefIndex >= 0
            ? children[lastClefIndex + 1] || null
            : children.find(child =>
                ["staff-details", "transpose", "directive", "measure-style"]
                    .includes(child.localName)
            ) || null;
        attributes.insertBefore(clef, insertBefore);
    }

    function createMeasureAttributes(xmlDocument, measure) {
        const attributes = createMusicXmlElement(xmlDocument, "attributes");
        const insertBefore = Array.from(measure.children).find(child =>
            ["direction", "note", "backup", "forward", "harmony", "figured-bass", "barline"]
                .includes(child.localName)
        ) || null;
        measure.insertBefore(attributes, insertBefore);
        return attributes;
    }

    function updateMeasureClef(xmlDocument, measure, staffNumber, clefSettings) {
        const attributesList = getChildren(measure, "attributes");
        const existingClefs = attributesList.flatMap(attributes =>
            getChildren(attributes, "clef")
                .filter(clef => getClefStaffNumber(clef) === staffNumber)
                .map(clef => ({ attributes, clef }))
        );
        const existingClef = existingClefs[0]?.clef;
        if (existingClef &&
            getChildren(existingClef, "sign")[0]?.textContent.trim() === clefSettings.sign &&
            getChildren(existingClef, "line")[0]?.textContent.trim() === clefSettings.line &&
            Number(getChildren(existingClef, "clef-octave-change")[0]?.textContent || 0) ===
                clefSettings.octaveChange &&
            existingClefs.length === 1) {
            return false;
        }

        const attributes = existingClefs[0]?.attributes ||
            attributesList[0] ||
            createMeasureAttributes(xmlDocument, measure);
        for (const { clef } of existingClefs) clef.remove();
        insertClefIntoAttributes(
            attributes,
            createClefElement(xmlDocument, staffNumber, clefSettings)
        );
        return true;
    }

    function setPaletteState(clefName, active) {
        writeFrameWindow?.postMessage({
            channel: "viritura-index-new",
            type: "clef-placement-state",
            clef: clefName,
            active
        }, "*");
    }

    function cancel(notifyPalette = true) {
        if (!activeClefName) return;
        const clefName = activeClefName;
        activeClefName = null;
        scoreContainer.style.cursor = previousCursor;
        previousCursor = "";
        if (notifyPalette) setPaletteState(clefName, false);
    }

    function start(clefName) {
        if (!clefs.has(clefName)) {
            throw new RangeError(`La clef « ${clefName} » n’est pas prise en charge.`);
        }
        if (!window.PartitionClick.getMusicXmlDocument()) {
            window.alert("Ouvrez une partition MusicXML avant de choisir une clef.");
            setPaletteState(clefName, false);
            return false;
        }

        cancel(false);
        activeClefName = clefName;
        previousCursor = scoreContainer.style.cursor;
        scoreContainer.style.cursor = "crosshair";
        setPaletteState(clefName, true);
        return true;
    }

    async function applyClef(result, clefName) {
        const xmlDocument = window.PartitionClick.getMusicXmlDocument();
        const staffNumber = result.staffNumber || 1;
        const measure = getPartMeasure(xmlDocument, result);
        if (!measure) {
            throw new Error("Impossible d’identifier la mesure et la portée cliquées.");
        }
        if (!updateMeasureClef(xmlDocument, measure, staffNumber, clefs.get(clefName))) {
            cancel();
            return;
        }

        const rendered = await window.FileActions.updateMusicXml(
            xmlDocument,
            `Changed clef to ${clefName} in measure ${result.measure}`
        );
        if (!rendered) throw new Error("La partition n’a pas pu être actualisée.");
        cancel();
    }

    function handlePartitionClick(event) {
        if (!activeClefName) return;
        const clefName = activeClefName;
        event.stopImmediatePropagation();
        applyClef(event.detail, clefName).catch(error => {
            console.error("Could not change the selected staff clef.", error);
            window.alert(`Impossible de modifier la clef : ${error.message || error}`);
            cancel();
        });
    }

    function handleKeyDown(event) {
        if (activeClefName && event.key === "Escape") {
            event.preventDefault();
            cancel();
        }
    }

    function handleContextMenu(event) {
        if (!activeClefName || !scoreContainer.contains(event.target)) return;
        event.preventDefault();
        cancel();
    }

    function handlePlacementMessage(event, message) {
        if (message.active) start(message.clef);
        else cancel();
    }

    function initialize(writeFrame, container) {
        if (isInitialized) return;
        if (!writeFrame || typeof writeFrame.postMessage !== "function" ||
            !(container instanceof Element)) {
            throw new TypeError("ClefActions requires the write screen and score container.");
        }

        isInitialized = true;
        writeFrameWindow = writeFrame;
        scoreContainer = container;
        window.ButtonActionList.addMessages(window, "viritura-index-new", [{
            message: "clef-placement",
            types: { clef: "string", active: "boolean" },
            source: writeFrame,
            handler: "handlePlacementMessage"
        }], { handlePlacementMessage });
        window.addEventListener("viritura:partition-click", handlePartitionClick, true);
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("contextmenu", handleContextMenu);
    }

    window.ClefActions = Object.freeze({ initialize, start, cancel });
})();
