"use strict";

(() => {
  function getXmlChildren(element, localName) {
    return Array.from(element?.children || [])
      .filter(child => child.localName === localName);
  }

  function getXmlDescendants(element, localName) {
    return Array.from(element?.getElementsByTagName("*") || [])
      .filter(descendant => descendant.localName === localName);
  }

  function getXmlChild(element, localName) {
    return getXmlChildren(element, localName)[0] || null;
  }

  function getMusicXmlParts(root, partId) {
    if (root.localName === "score-timewise") {
      return getXmlChildren(root, "measure").flatMap(measure =>
        getXmlChildren(measure, "part")
          .filter(part => part.getAttribute("id") === partId)
      );
    }
    return getXmlChildren(root, "part")
      .filter(part => part.getAttribute("id") === partId);
  }

  function getDisplayInstruments(xmlDocument) {
    const root = xmlDocument.documentElement;
    const partList = getXmlChild(root, "part-list");
    const instrumentsByName = new Map();

    getXmlChildren(partList, "score-part").forEach(scorePart => {
      const partId = scorePart.getAttribute("id");
      if (!partId) return;

      const name = getXmlChild(scorePart, "part-name")?.textContent.trim() || partId;
      const key = name.trim().toLocaleLowerCase();
      let instrument = instrumentsByName.get(key);
      if (!instrument) {
        instrument = { name, staves: [] };
        instrumentsByName.set(key, instrument);
      }

      const parts = getMusicXmlParts(root, partId);
      const staffCount = Math.max(
        1,
        ...parts.flatMap(part => getXmlDescendants(part, "attributes"))
          .flatMap(attributes => getXmlChildren(attributes, "staves"))
          .map(element => Number.parseInt(element.textContent, 10))
          .filter(count => Number.isInteger(count) && count > 0)
      );
      const stavesByNumber = new Map();
      const getOrCreateStaff = staffNumber => {
        let staff = stavesByNumber.get(staffNumber);
        if (!staff) {
          staff = {
            partId,
            staffNumber,
            label: `Staff ${staffNumber}`,
            voices: new Set(),
            lyricVoices: new Set()
          };
          stavesByNumber.set(staffNumber, staff);
        }
        return staff;
      };

      for (let staffNumber = 1; staffNumber <= staffCount; staffNumber++) {
        getOrCreateStaff(String(staffNumber));
      }
      parts.flatMap(part => getXmlDescendants(part, "note")).forEach(note => {
        const staffNumber = getXmlChild(note, "staff")?.textContent.trim() || "1";
        const voiceId = getXmlChild(note, "voice")?.textContent.trim() || "1";
        const staff = getOrCreateStaff(staffNumber);
        staff.voices.add(voiceId);
        if (getXmlChildren(note, "lyric").length > 0) {
          staff.lyricVoices.add(voiceId);
        }
      });

      instrument.staves.push(...Array.from(stavesByNumber.values(), staff => ({
        ...staff,
        voices: Array.from(staff.voices),
        lyricVoices: Array.from(staff.lyricVoices)
      })));
    });

    return Array.from(instrumentsByName.values());
  }

  function createController({ osmd, dialogFrame, renderScore }) {
    let instruments = [];
    let dialogLoaded = false;
    let hiddenVoices = new Map();
    let lyricsVisibility = new Map();

    function getStaffKey(partId, staffNumber) {
      return JSON.stringify([partId, String(staffNumber)]);
    }

    function getVoiceKey(partId, staffNumber, voiceId) {
      return JSON.stringify([partId, String(staffNumber), String(voiceId)]);
    }

    function isVoiceHidden(partId, staffNumber, voiceId) {
      return hiddenVoices
        .get(getStaffKey(partId, staffNumber))
        ?.has(String(voiceId)) || false;
    }

    function setVoiceHidden(partId, staffNumber, voiceId, hidden) {
      const staffKey = getStaffKey(partId, staffNumber);
      const voice = String(voiceId);
      let voices = hiddenVoices.get(staffKey);
      if (hidden) {
        if (!voices) {
          voices = new Set();
          hiddenVoices.set(staffKey, voices);
        }
        voices.add(voice);
      } else {
        voices?.delete(voice);
        if (voices?.size === 0) hiddenVoices.delete(staffKey);
      }
    }

    function postState() {
      if (!dialogLoaded) return;
      dialogFrame.contentWindow.postMessage({
        type: "display-state",
        instruments,
        hiddenVoices: Object.fromEntries(Array.from(hiddenVoices, ([key, voices]) => [
          key,
          Array.from(voices)
        ])),
        lyricsVisibility: Object.fromEntries(lyricsVisibility)
      }, "*");
    }

    function postError(error) {
      if (!dialogLoaded) return;
      dialogFrame.contentWindow.postMessage({
        type: "display-error",
        message: `Impossible de modifier l’affichage : ${error.message || error}`
      }, "*");
    }

    function setDocument(xmlDocument, resetState) {
      instruments = xmlDocument ? getDisplayInstruments(xmlDocument) : [];
      if (resetState) {
        hiddenVoices.clear();
        lyricsVisibility.clear();
      }
      postState();
    }

    function prepareHiddenDisplayStaves() {
      const fullyHiddenStaves = new Set();
      instruments.forEach(instrument => {
        instrument.staves.forEach(staff => {
          if (staff.voices.length > 0 &&
              staff.voices.every(voice => isVoiceHidden(
                staff.partId,
                staff.staffNumber,
                voice
              ))) {
            fullyHiddenStaves.add(getStaffKey(staff.partId, staff.staffNumber));
          }
        });
      });

      const measures = osmd.GraphicSheet.measureList.flat(Infinity);
      const staffs = [...new Set(measures.map(measure => measure.parentStaff).filter(Boolean))];
      const hiddenStaffs = staffs.filter(staff => fullyHiddenStaves.has(
        getStaffKey(staff.parentInstrument?.idString, staff.id || "1")
      ));
      const hideEntireScore = staffs.length > 0 && hiddenStaffs.length === staffs.length;

      staffs.forEach(staff => {
        const staffKey = getStaffKey(
          staff.parentInstrument?.idString,
          staff.id || "1"
        );
        staff.Visible = hideEntireScore || !fullyHiddenStaves.has(staffKey);
      });
      return hideEntireScore;
    }

    function getXmlPartAncestor(element) {
      for (let current = element; current; current = current.parentElement) {
        if (current.localName === "part") return current;
      }
      return null;
    }

    function hideLyricWordDashes(graphicalLyricWord) {
      const entries = graphicalLyricWord?.graphicalLyricsEntries || [];
      for (let index = 0; index + 1 < entries.length; index++) {
        const firstLabel = entries[index].graphicalLabel?.SVGNode;
        const secondLabel = entries[index + 1].graphicalLabel?.SVGNode;
        const svg = firstLabel?.closest("svg");
        if (!svg || !firstLabel.isConnected || !secondLabel?.isConnected) continue;

        const firstBox = firstLabel.getBBox();
        const secondBox = secondLabel.getBBox();
        const firstRight = firstBox.x + firstBox.width;
        const secondLeft = secondBox.x;
        const minX = Math.min(firstRight, secondLeft);
        const maxX = Math.max(firstRight, secondLeft);
        const sameSvg = secondLabel.closest("svg") === svg;
        const sameLine = sameSvg &&
          Math.abs(firstBox.y - secondBox.y) <= 2 &&
          secondLeft >= firstRight;
        const dashElements = Array.from(svg.querySelectorAll("g.vf-text.dash"));
        const matchingDashes = dashElements.filter(dash => {
          const box = dash.getBBox();
          const centerX = box.x + box.width / 2;
          return sameLine &&
            Math.abs(box.y - firstBox.y) <= 2 &&
            centerX >= minX - 2 && centerX <= maxX + 2;
        });

        if (matchingDashes.length > 0) {
          matchingDashes.forEach(dash => {
            dash.style.display = "none";
          });
          continue;
        }

        const wrapsLine = !sameSvg || Math.abs(firstBox.y - secondBox.y) > 2 ||
          secondBox.x < firstBox.x;
        if (!wrapsLine) continue;
        const fontSize = Number.parseFloat(
          firstLabel.querySelector("text")?.getAttribute("font-size") || ""
        ) || 16;
        const lineEndDash = dashElements
          .map(dash => ({ dash, box: dash.getBBox() }))
          .filter(({ box }) => (
            Math.abs(box.y - firstBox.y) <= 2 &&
            box.x + box.width / 2 >= firstRight - 2 &&
            box.x + box.width / 2 <= firstRight + fontSize * 2
          ))
          .sort((left, right) => left.box.x - right.box.x)[0]?.dash;
        if (lineEndDash) lineEndDash.style.display = "none";
      }
    }

    function applyHiddenDisplayVoices() {
      const hiddenLyricWords = new Set();
      for (const measure of osmd.GraphicSheet.measureList.flat(Infinity)) {
        for (const staffEntry of measure.staffEntries || []) {
          for (const voiceEntry of staffEntry.graphicalVoiceEntries || []) {
            for (const graphicalNote of voiceEntry.notes || []) {
              const sourceNote = graphicalNote.sourceNote?.SourceXmlElement;
              const partId = getXmlPartAncestor(sourceNote)?.getAttribute("id");
              if (!sourceNote || !partId) continue;

              const staffNumber = getXmlChild(sourceNote, "staff")?.textContent.trim() || "1";
              const voiceId = getXmlChild(sourceNote, "voice")?.textContent.trim() || "1";
              if (!isVoiceHidden(partId, staffNumber, voiceId)) continue;

              const svgElement = graphicalNote.getSVGGElement();
              if (svgElement) svgElement.style.display = "none";
              graphicalNote.setVisible(false);
            }
          }

          for (const lyric of staffEntry.lyricsEntries || []) {
            const sourceVoiceEntry = lyric.lyricsEntry?.parent;
            const sourceNote = sourceVoiceEntry?.notes?.[0]?.SourceXmlElement;
            const partId = getXmlPartAncestor(sourceNote)?.getAttribute("id") ||
              sourceVoiceEntry?.parentSourceStaffEntry?.parentStaff?.parentInstrument?.idString;
            if (!partId) continue;

            const staffNumber = sourceNote
              ? getXmlChild(sourceNote, "staff")?.textContent.trim() || "1"
              : String(sourceVoiceEntry?.parentSourceStaffEntry?.parentStaff?.id || "1");
            const voiceId = sourceNote
              ? getXmlChild(sourceNote, "voice")?.textContent.trim() || "1"
              : String(sourceVoiceEntry?.parentVoice?.voiceId || "1");
            const visibility = lyricsVisibility.get(
              getVoiceKey(partId, staffNumber, voiceId)
            ) || "all";
            const verseNumber = String(lyric.lyricsEntry?.verseNumber || "1");
            const shouldDisplay = !isVoiceHidden(partId, staffNumber, voiceId) &&
              (visibility === "all" || (visibility === "first" && verseNumber === "1"));
            if (shouldDisplay) continue;

            const graphicalLyricWord = lyric.graphicalLyricWord;
            if (graphicalLyricWord && !hiddenLyricWords.has(graphicalLyricWord)) {
              hiddenLyricWords.add(graphicalLyricWord);
              hideLyricWordDashes(graphicalLyricWord);
            }
            const lyricLabel = lyric.graphicalLabel?.SVGNode;
            if (lyricLabel) lyricLabel.style.display = "none";
          }
        }
      }
    }

    function handleVisibilityChange(message) {
      if (message.type === "display-set-voice-visibility") {
        if (
          typeof message.partId !== "string" ||
          typeof message.staffNumber !== "string" ||
          typeof message.voiceId !== "string" ||
          typeof message.hidden !== "boolean"
        ) return;
        const staff = instruments
          .flatMap(instrument => instrument.staves)
          .find(item =>
            item.partId === message.partId &&
            item.staffNumber === message.staffNumber &&
            item.voices.includes(message.voiceId)
          );
        if (!staff) return;
        setVoiceHidden(
          message.partId,
          message.staffNumber,
          message.voiceId,
          message.hidden
        );
      } else if (message.type === "display-set-instrument-visibility") {
        if (typeof message.instrumentName !== "string" ||
            typeof message.hidden !== "boolean") return;
        const key = message.instrumentName.trim().toLocaleLowerCase();
        const instrument = instruments.find(item =>
          item.name.trim().toLocaleLowerCase() === key
        );
        if (!instrument) return;
        instrument.staves.forEach(staff => {
          staff.voices.forEach(voice => {
            setVoiceHidden(staff.partId, staff.staffNumber, voice, message.hidden);
          });
        });
      } else if (message.type === "display-set-lyrics-visibility") {
        if (
          typeof message.partId !== "string" ||
          typeof message.staffNumber !== "string" ||
          typeof message.voiceId !== "string" ||
          !["all", "none", "first"].includes(message.visibility)
        ) return;
        const staff = instruments
          .flatMap(instrument => instrument.staves)
          .find(item =>
            item.partId === message.partId &&
            item.staffNumber === message.staffNumber &&
            item.lyricVoices.includes(message.voiceId)
          );
        if (!staff) return;
        const voiceKey = getVoiceKey(
          message.partId,
          message.staffNumber,
          message.voiceId
        );
        const previousVisibility = lyricsVisibility.get(voiceKey) || "all";
        if (previousVisibility === message.visibility) return;
        if (message.visibility === "all") lyricsVisibility.delete(voiceKey);
        else lyricsVisibility.set(voiceKey, message.visibility);
      } else {
        return;
      }

      renderScore().then(postState).catch(error => {
        console.error("Could not change the displayed instruments or voices.", error);
        postState();
        postError(error);
      });
    }

    function handleMessage(event) {
      if (event.source !== dialogFrame.contentWindow || !event.data ||
          typeof event.data !== "object") return;
      if (event.data.type === "display-dialog-ready") {
        dialogLoaded = true;
        postState();
        return;
      }
      handleVisibilityChange(event.data);
    }

    return Object.freeze({
      applyHiddenVoices: applyHiddenDisplayVoices,
      handleMessage,
      postState,
      prepareHiddenStaves: prepareHiddenDisplayStaves,
      setDocument
    });
  }

  window.ViewerDisplay = Object.freeze({ createController });
})();
