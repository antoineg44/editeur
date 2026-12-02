"use strict";

(() => {
  const pitchSteps = ["C", "D", "E", "F", "G", "A", "B"];
  const naturalSemitones = [0, 2, 4, 5, 7, 9, 11];
  const sharpOrder = ["F", "C", "G", "D", "A", "E", "B"];
  const flatOrder = ["B", "E", "A", "D", "G", "C", "F"];
  const keyTonicsByFifths = new Map([
    [-7, { step: "C", alter: -1 }],
    [-6, { step: "G", alter: -1 }],
    [-5, { step: "D", alter: -1 }],
    [-4, { step: "A", alter: -1 }],
    [-3, { step: "E", alter: -1 }],
    [-2, { step: "B", alter: -1 }],
    [-1, { step: "F", alter: 0 }],
    [0, { step: "C", alter: 0 }],
    [1, { step: "G", alter: 0 }],
    [2, { step: "D", alter: 0 }],
    [3, { step: "A", alter: 0 }],
    [4, { step: "E", alter: 0 }],
    [5, { step: "B", alter: 0 }],
    [6, { step: "F", alter: 1 }],
    [7, { step: "C", alter: 1 }]
  ]);
  const keyFifthsByTonic = new Map(Array.from(keyTonicsByFifths, ([fifths, tonic]) => [
    `${tonic.step}:${tonic.alter}`,
    fifths
  ]));
  const keyModeOffsets = new Map([
    ["major", { diatonic: 0, chromatic: 0 }],
    ["ionian", { diatonic: 0, chromatic: 0 }],
    ["minor", { diatonic: 5, chromatic: 9 }],
    ["aeolian", { diatonic: 5, chromatic: 9 }],
    ["dorian", { diatonic: 1, chromatic: 2 }],
    ["phrygian", { diatonic: 2, chromatic: 4 }],
    ["lydian", { diatonic: 3, chromatic: 5 }],
    ["mixolydian", { diatonic: 4, chromatic: 7 }],
    ["locrian", { diatonic: 6, chromatic: 11 }],
    ["none", { diatonic: 0, chromatic: 0 }]
  ]);
  const accidentalNames = new Map([
    [-2, "flat-flat"],
    [-1.5, "three-quarters-flat"],
    [-1, "flat"],
    [-0.5, "quarter-flat"],
    [0, "natural"],
    [0.5, "quarter-sharp"],
    [1, "sharp"],
    [1.5, "three-quarters-sharp"],
    [2, "double-sharp"]
  ]);
  const diatonicStepsBySemitones = new Map([
    [-12, [-7]], [-11, [-6, -7]], [-10, [-6, -5]],
    [-9, [-5, -6]], [-8, [-5, -4]], [-7, [-4, -5]],
    [-6, [-4, -3]], [-5, [-3, -2]], [-4, [-2, -3]],
    [-3, [-2, -1]], [-2, [-1, -2]], [-1, [-1, 0]],
    [0, [0]],
    [1, [1, 0]], [2, [1, 2]], [3, [2, 1]], [4, [2, 3]],
    [5, [3, 2]], [6, [3, 4]], [7, [4, 3]], [8, [4, 5]],
    [9, [5, 4]], [10, [5, 6]], [11, [6, 5]], [12, [7]]
  ]);

  function getXmlChildren(element, localName) {
    return Array.from(element?.children || [])
      .filter(child => child.localName === localName);
  }

  function getXmlChild(element, localName) {
    return getXmlChildren(element, localName)[0] || null;
  }

  function getXmlDescendants(element, localName) {
    return Array.from(element.getElementsByTagName("*"))
      .filter(descendant => descendant.localName === localName);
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

  function normalizeMusicXmlNumber(value) {
    const normalized = Math.round(value * 1e8) / 1e8;
    return Object.is(normalized, -0) ? 0 : normalized;
  }

  function transposeMusicXmlPitch(step, alter, octave, diatonic, chromatic) {
    const sourceStepIndex = pitchSteps.indexOf(step);
    if (sourceStepIndex < 0 || !Number.isInteger(octave)) {
      throw new Error("Une note MusicXML contient une hauteur invalide.");
    }

    const targetPosition = sourceStepIndex + diatonic;
    const targetStepIndex = ((targetPosition % pitchSteps.length) + pitchSteps.length) %
      pitchSteps.length;
    const targetOctave = octave + Math.floor(targetPosition / pitchSteps.length);
    const sourceSemitones = octave * 12 + naturalSemitones[sourceStepIndex] + alter;
    const targetAlter = normalizeMusicXmlNumber(
      sourceSemitones + chromatic -
      (targetOctave * 12 + naturalSemitones[targetStepIndex])
    );
    return {
      step: pitchSteps[targetStepIndex],
      octave: targetOctave,
      alter: targetAlter
    };
  }

  function getKeyAlteration(step, fifths) {
    if (fifths > 0) return sharpOrder.slice(0, fifths).includes(step) ? 1 : 0;
    if (fifths < 0) return flatOrder.slice(0, -fifths).includes(step) ? -1 : 0;
    return 0;
  }

  function transposeMusicXmlKey(key, diatonic, chromatic) {
    const fifthsElement = getXmlChild(key, "fifths");
    const fifths = Number(fifthsElement?.textContent);
    if (!fifthsElement || !keyTonicsByFifths.has(fifths)) {
      throw new Error("Impossible de transposer une armure non standard.");
    }

    const mode = getXmlChild(key, "mode")?.textContent.trim().toLowerCase() || "major";
    const modeOffset = keyModeOffsets.get(mode);
    if (!modeOffset) {
      throw new Error(`Le mode MusicXML « ${mode} » ne peut pas être transposé.`);
    }

    const majorTonic = keyTonicsByFifths.get(fifths);
    const sourceTonic = transposeMusicXmlPitch(
      majorTonic.step,
      majorTonic.alter,
      4,
      modeOffset.diatonic,
      modeOffset.chromatic
    );
    const targetTonic = transposeMusicXmlPitch(
      sourceTonic.step,
      sourceTonic.alter,
      sourceTonic.octave,
      diatonic,
      chromatic
    );
    const targetMajorTonic = transposeMusicXmlPitch(
      targetTonic.step,
      targetTonic.alter,
      targetTonic.octave,
      -modeOffset.diatonic,
      -modeOffset.chromatic
    );
    const targetFifths = keyFifthsByTonic.get(
      `${targetMajorTonic.step}:${targetMajorTonic.alter}`
    );
    if (targetFifths === undefined) {
      throw new Error("L’armure résultante dépasse les armures MusicXML standard.");
    }
    fifthsElement.textContent = String(targetFifths);
    return targetFifths;
  }

  function transposeMusicXmlNote(note, diatonic, chromatic, fifths) {
    const pitch = getXmlChild(note, "pitch");
    if (!pitch) return false;

    const stepElement = getXmlChild(pitch, "step");
    const octaveElement = getXmlChild(pitch, "octave");
    const alterElement = getXmlChild(pitch, "alter");
    const step = stepElement?.textContent.trim().toUpperCase();
    const octave = Number(octaveElement?.textContent);
    const alter = Number(alterElement?.textContent || 0);
    if (!Number.isFinite(alter)) {
      throw new Error("Une note MusicXML contient une altération invalide.");
    }

    const target = transposeMusicXmlPitch(step, alter, octave, diatonic, chromatic);
    const keyAlteration = getKeyAlteration(target.step, fifths);
    if (!accidentalNames.has(target.alter) &&
        Math.abs(target.alter - keyAlteration) >= 1e-8) {
      throw new Error("Une note transposée nécessiterait une altération non prise en charge.");
    }

    stepElement.textContent = target.step;
    octaveElement.textContent = String(target.octave);
    if (Math.abs(target.alter) < 1e-8 && keyAlteration === 0) {
      alterElement?.remove();
    } else if (alterElement) {
      alterElement.textContent = String(target.alter);
    } else {
      const elementName = pitch.prefix ? `${pitch.prefix}:alter` : "alter";
      const newAlter = pitch.namespaceURI
        ? pitch.ownerDocument.createElementNS(pitch.namespaceURI, elementName)
        : pitch.ownerDocument.createElement(elementName);
      newAlter.textContent = String(target.alter);
      pitch.insertBefore(newAlter, octaveElement);
    }

    const accidental = getXmlChild(note, "accidental");
    if (accidental) {
      const accidentalName = accidentalNames.get(target.alter);
      if (!accidentalName) {
        throw new Error("Une altération de note MusicXML ne peut pas être représentée.");
      }
      accidental.textContent = accidentalName;
    }
    return true;
  }

  function transposeMusicXmlHarmonyPitch(harmony, elementName, diatonic, chromatic) {
    const pitch = getXmlChild(harmony, elementName);
    const stepName = elementName === "root" ? "root-step" : "bass-step";
    const alterName = elementName === "root" ? "root-alter" : "bass-alter";
    const stepElement = getXmlChild(pitch, stepName);
    if (!stepElement) return;

    const alterElement = getXmlChild(pitch, alterName);
    const alter = Number(alterElement?.textContent || 0);
    if (!Number.isFinite(alter)) {
      throw new Error("Un accord MusicXML contient une altération invalide.");
    }
    const target = transposeMusicXmlPitch(
      stepElement.textContent.trim().toUpperCase(),
      alter,
      4,
      diatonic,
      chromatic
    );
    stepElement.textContent = target.step;
    if (Math.abs(target.alter) < 1e-8) {
      alterElement?.remove();
    } else if (alterElement) {
      alterElement.textContent = String(target.alter);
    } else {
      const elementNameWithPrefix = pitch.prefix
        ? `${pitch.prefix}:${alterName}`
        : alterName;
      const newAlter = pitch.namespaceURI
        ? pitch.ownerDocument.createElementNS(pitch.namespaceURI, elementNameWithPrefix)
        : pitch.ownerDocument.createElement(elementNameWithPrefix);
      newAlter.textContent = String(target.alter);
      pitch.appendChild(newAlter);
    }
  }

  function transposeMusicXmlCandidate(document, semitones, diatonic) {
    const root = document.documentElement;
    const timewise = root.localName === "score-timewise";
    const partIds = Array.from(new Set(
      getXmlDescendants(root, "part")
        .map(part => part.getAttribute("id"))
        .filter(Boolean)
    ));
    let transposedNotes = 0;

    partIds.forEach(partId => {
      let defaultFifths = 0;
      const staffFifths = new Map();
      getMusicXmlParts(root, partId).forEach(part => {
        const measures = timewise ? [part] : getXmlChildren(part, "measure");
        measures.forEach(measure => {
          Array.from(measure.children).forEach(child => {
            if (child.localName === "attributes") {
              const keys = getXmlChildren(child, "key");
              const sharedKeys = keys.filter(key => !key.hasAttribute("number"));
              if (sharedKeys.length > 0) {
                sharedKeys.forEach(key => {
                  defaultFifths = transposeMusicXmlKey(key, diatonic, semitones);
                });
                staffFifths.clear();
              }
              keys.filter(key => key.hasAttribute("number")).forEach(key => {
                staffFifths.set(
                  key.getAttribute("number"),
                  transposeMusicXmlKey(key, diatonic, semitones)
                );
              });
            } else if (child.localName === "note") {
              const staffNumber = getXmlChild(child, "staff")?.textContent.trim() || "1";
              if (transposeMusicXmlNote(
                child,
                diatonic,
                semitones,
                staffFifths.get(staffNumber) ?? defaultFifths
              )) {
                transposedNotes++;
              }
            } else if (child.localName === "harmony") {
              transposeMusicXmlHarmonyPitch(child, "root", diatonic, semitones);
              transposeMusicXmlHarmonyPitch(child, "bass", diatonic, semitones);
            }
          });
        });
      });
    });
    return transposedNotes;
  }

  function transposeMusicXmlDocument(sourceDocument, semitones) {
    if (!Number.isInteger(semitones) || semitones < -12 || semitones > 12) {
      throw new Error("Choisissez un intervalle entre -12 et +12 demi-tons.");
    }
    if (!["score-partwise", "score-timewise"].includes(
      sourceDocument.documentElement.localName
    )) {
      throw new Error("Le document ne semble pas être une partition MusicXML.");
    }
    if (semitones === 0) {
      return { document: sourceDocument.cloneNode(true), noteCount: 0 };
    }

    let lastError = null;
    for (const diatonic of diatonicStepsBySemitones.get(semitones)) {
      const document = sourceDocument.cloneNode(true);
      try {
        const noteCount = transposeMusicXmlCandidate(document, semitones, diatonic);
        return { document, noteCount };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("Aucune notation compatible n’a été trouvée.");
  }

  window.ViewerTranspose = Object.freeze({
    transposeMusicXmlDocument
  });
})();
