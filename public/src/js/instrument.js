"use strict";

(() => {
    let updateCurrentMusicXml = null;
    let updateSetupInstruments = null;
    let getCurrentMusicXmlDocument = null;
    let renderMusicXmlDocument = null;
    let osmd = null;
    const hiddenVoiceIds = new Map();
    const lyricsVisibilityByVoice = new Map();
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

    function getXmlChildren(parent, name) {
        return parent
            ? Array.from(parent.children).filter(element => element.localName === name)
            : [];
    }

    function getXmlChild(parent, name) {
        return getXmlChildren(parent, name)[0] || null;
    }

    function createMusicXmlElement(xmlDocument, name) {
        const root = xmlDocument.documentElement;
        const qualifiedName = root.prefix ? `${root.prefix}:${name}` : name;
        return root.namespaceURI
            ? xmlDocument.createElementNS(root.namespaceURI, qualifiedName)
            : xmlDocument.createElement(qualifiedName);
    }

    function appendMusicXmlText(parent, name, value) {
        const element = createMusicXmlElement(parent.ownerDocument, name);
        element.textContent = String(value);
        parent.appendChild(element);
        return element;
    }

    function getMusicXmlInstrumentNames(xmlDocument) {
        const partList = getXmlChild(xmlDocument.documentElement, "part-list");
        return getXmlChildren(partList, "score-part")
            .map(scorePart => {
                const partName = getXmlChild(scorePart, "part-name");
                return partName?.textContent.trim() || scorePart.getAttribute("id");
            })
            .filter(Boolean);
    }

    function normalizeInstrumentName(name) {
        return name.trim().toLocaleLowerCase();
    }

    function getMusicXmlStaffKey(partId, staffNumber) {
        return JSON.stringify([partId, String(staffNumber)]);
    }

    function getMusicXmlVoiceKey(partId, staffNumber, voiceId) {
        return JSON.stringify([partId, String(staffNumber), String(voiceId)]);
    }

    function isVoiceHidden(partId, staffNumber, voiceId) {
        return hiddenVoiceIds
            .get(getMusicXmlStaffKey(partId, staffNumber))
            ?.has(String(voiceId)) || false;
    }

    function shouldRenderLyrics(partId, staffNumber, voiceId, verseNumber) {
        if (isVoiceHidden(partId, staffNumber, voiceId)) return false;
        const visibility = lyricsVisibilityByVoice.get(
            getMusicXmlVoiceKey(partId, staffNumber, voiceId)
        ) || "all";
        return visibility === "all" ||
            (visibility === "first" && String(verseNumber || "1") === "1");
    }

    function getMusicXmlParts(xmlDocument, partId) {
        const root = xmlDocument.documentElement;
        if (root.localName === "score-timewise") {
            return getXmlChildren(root, "measure").flatMap(measure =>
                getXmlChildren(measure, "part").filter(part =>
                    part.getAttribute("id") === partId
                )
            );
        }
        return getXmlChildren(root, "part").filter(part =>
            part.getAttribute("id") === partId
        );
    }

    function getMusicXmlPartAttributes(xmlDocument, part) {
        if (xmlDocument.documentElement.localName === "score-timewise") {
            return getXmlChildren(part, "attributes");
        }
        return getXmlChildren(part, "measure").flatMap(measure =>
            getXmlChildren(measure, "attributes")
        );
    }

    function getMusicXmlVoiceGroups(xmlDocument) {
        const root = xmlDocument.documentElement;
        const partList = getXmlChild(root, "part-list");
        const groups = new Map();

        for (const scorePart of getXmlChildren(partList, "score-part")) {
            const name = getXmlChild(scorePart, "part-name")?.textContent.trim() ||
                scorePart.getAttribute("id");
            const key = normalizeInstrumentName(name);
            let group = groups.get(key);
            if (!group) {
                group = new Map();
                groups.set(key, group);
            }

            const partId = scorePart.getAttribute("id");
            const parts = getMusicXmlParts(xmlDocument, partId);
            for (const part of parts) {
                const declaredStaffCounts = Array.from(part.getElementsByTagName("*"))
                    .filter(element => element.localName === "staves")
                    .map(element => Number(element.textContent));
                const staffCount = Math.max(1, ...declaredStaffCounts.filter(Number.isInteger));
                function getOrCreateStaff(staffNumber) {
                    const staffKey = getMusicXmlStaffKey(partId, staffNumber);
                    let staff = group.get(staffKey);
                    if (!staff) {
                        staff = {
                            partId,
                            staffNumber,
                            voices: new Set(),
                            lyricVoices: new Set()
                        };
                        group.set(staffKey, staff);
                    }
                    return staff;
                }

                for (let staffNumber = 1; staffNumber <= staffCount; staffNumber++) {
                    getOrCreateStaff(String(staffNumber));
                }
                const notes = Array.from(part.getElementsByTagName("*"))
                    .filter(element => element.localName === "note");
                for (const note of notes) {
                    const staffNumber = getXmlChild(note, "staff")?.textContent.trim() || "1";
                    const voiceId = getXmlChild(note, "voice")?.textContent.trim() || "1";
                    const staff = getOrCreateStaff(staffNumber);
                    staff.voices.add(voiceId);
                    if (getXmlChildren(note, "lyric").length > 0) {
                        staff.lyricVoices.add(voiceId);
                    }
                }
            }
        }

        return Object.fromEntries(Array.from(groups, ([name, staves]) => [
            name,
            Array.from(staves.values(), (staff, index) => ({
                partId: staff.partId,
                staffNumber: staff.staffNumber,
                label: `Staff ${index + 1}`,
                voices: Array.from(staff.voices),
                lyricVoices: Array.from(staff.lyricVoices)
            }))
        ]));
    }

    function getMusicXmlInstrumentConfiguration(xmlDocument, instrumentName) {
        const partList = getXmlChild(xmlDocument.documentElement, "part-list");
        const matchingParts = getXmlChildren(partList, "score-part").filter(scorePart =>
            normalizeInstrumentName(
                getXmlChild(scorePart, "part-name")?.textContent.trim() ||
                scorePart.getAttribute("id")
            ) === normalizeInstrumentName(instrumentName)
        );
        if (!matchingParts.length) {
            throw new Error(`Could not find ${instrumentName} in the MusicXML score.`);
        }

        const staffGroups = getMusicXmlVoiceGroups(xmlDocument)[
            normalizeInstrumentName(instrumentName)
        ] || [];
        const staves = staffGroups.map(staff => {
            const part = getMusicXmlParts(xmlDocument, staff.partId)[0];
            const attributes = part
                ? getMusicXmlPartAttributes(xmlDocument, part)
                : [];
            const clefs = attributes.flatMap(item => getXmlChildren(item, "clef"));
            const clef = clefs.find(item =>
                item.getAttribute("number") === staff.staffNumber
            ) || (staff.staffNumber === "1"
                ? clefs.find(item => !item.hasAttribute("number"))
                : null);
            const transposes = attributes.flatMap(item => getXmlChildren(item, "transpose"));
            const transpose = transposes.find(item =>
                item.getAttribute("number") === staff.staffNumber
            ) || transposes.find(item => !item.hasAttribute("number"));
            const value = (parent, name) =>
                Number(getXmlChild(parent, name)?.textContent || 0);
            const clefSign = getXmlChild(clef, "sign")?.textContent.trim() || "G";
            const doubleElement = getXmlChild(transpose, "double");
            return {
                partId: staff.partId,
                staffNumber: staff.staffNumber,
                label: staff.label,
                clef: {
                    sign: clefSign,
                    line: getXmlChild(clef, "line")?.textContent.trim() ||
                        ({ G: "2", F: "4", C: "3" }[clefSign] || ""),
                    octaveChange: value(clef, "clef-octave-change")
                },
                transpose: {
                    diatonic: value(transpose, "diatonic"),
                    chromatic: value(transpose, "chromatic"),
                    octaveChange: value(transpose, "octave-change"),
                    double: Boolean(doubleElement) &&
                        !["no", "false", "0"].includes(doubleElement.textContent.trim().toLowerCase())
                }
            };
        });
        const firstPart = matchingParts[0];
        const firstInstrument = getXmlChild(firstPart, "score-instrument");
        return {
            name: getXmlChild(firstPart, "part-name")?.textContent.trim() || instrumentName,
            abbreviation: getXmlChild(firstPart, "part-abbreviation")?.textContent.trim() || "",
            sound: getXmlChild(firstInstrument, "instrument-name")?.textContent.trim() || "",
            staves
        };
    }

    function validateInstrumentConfiguration(instrumentName, configuration, xmlDocument) {
        if (!configuration || typeof configuration !== "object" ||
            typeof configuration.name !== "string" ||
            typeof configuration.abbreviation !== "string" ||
            typeof configuration.sound !== "string" ||
            !configuration.name.trim() || !configuration.sound.trim() ||
            !Array.isArray(configuration.staves)) {
            throw new TypeError("Instrument settings must include a name, sound, abbreviation, and staff settings.");
        }

        const staffGroups = getMusicXmlVoiceGroups(xmlDocument)[
            normalizeInstrumentName(instrumentName)
        ];
        if (!staffGroups || configuration.staves.length !== staffGroups.length) {
            throw new Error("The instrument's staff list changed before the settings were saved.");
        }
        const expected = new Set(staffGroups.map(staff =>
            getMusicXmlStaffKey(staff.partId, staff.staffNumber)
        ));
        const received = new Set();
        const allowedClefSigns = new Set(["G", "F", "C", "percussion", "TAB", "jianpu", "none"]);
        const validatedStaves = configuration.staves.map(staff => {
            if (!staff || typeof staff.partId !== "string" ||
                typeof staff.staffNumber !== "string" ||
                !expected.has(getMusicXmlStaffKey(staff.partId, staff.staffNumber)) ||
                received.has(getMusicXmlStaffKey(staff.partId, staff.staffNumber))) {
                throw new TypeError("Instrument settings contain an unknown or duplicate staff.");
            }
            received.add(getMusicXmlStaffKey(staff.partId, staff.staffNumber));
            const clef = staff.clef;
            const transpose = staff.transpose;
            if (!Number.isInteger(Number(staff.staffNumber)) ||
                Number(staff.staffNumber) < 1 ||
                !clef || !allowedClefSigns.has(clef.sign) ||
                (clef.line !== "" && (!Number.isInteger(Number(clef.line)) ||
                    Number(clef.line) < 1 || Number(clef.line) > 5)) ||
                (["G", "F", "C"].includes(clef.sign) && clef.line === "") ||
                (clef.octaveChange !== null &&
                    (!Number.isInteger(clef.octaveChange) || Math.abs(clef.octaveChange) > 2)) ||
                !transpose ||
                !Number.isInteger(transpose.diatonic) ||
                !Number.isFinite(transpose.chromatic) ||
                !Number.isInteger(transpose.octaveChange) ||
                Math.abs(transpose.octaveChange) > 4 ||
                typeof transpose.double !== "boolean") {
                throw new TypeError(`The clef or transposition for ${staff.label || "a staff"} is invalid.`);
            }
            return {
                partId: staff.partId,
                staffNumber: staff.staffNumber,
                clef: {
                    sign: clef.sign,
                    line: clef.line === "" ? null : Number(clef.line),
                    octaveChange: clef.octaveChange || 0
                },
                transpose: {
                    diatonic: transpose.diatonic,
                    chromatic: transpose.chromatic,
                    octaveChange: transpose.octaveChange,
                    double: transpose.double
                }
            };
        });
        if (received.size !== expected.size) {
            throw new Error("Instrument settings must include every staff.");
        }
        return {
            name: configuration.name.trim(),
            abbreviation: configuration.abbreviation.trim(),
            sound: configuration.sound.trim(),
            staves: validatedStaves
        };
    }

    function insertBeforeFirstMusicXmlChild(parent, child, names) {
        const before = Array.from(parent.children).find(element =>
            names.includes(element.localName)
        );
        parent.insertBefore(child, before || null);
    }

    function setXmlTextChild(parent, name, value, beforeNames) {
        let child = getXmlChild(parent, name);
        if (value === null || value === "") {
            child?.remove();
            return null;
        }
        if (!child) {
            child = createMusicXmlElement(parent.ownerDocument, name);
            insertBeforeFirstMusicXmlChild(
                parent,
                child,
                Array.isArray(beforeNames) ? beforeNames : beforeNames ? [beforeNames] : []
            );
        }
        child.textContent = String(value);
        return child;
    }

    function getOrCreateMusicXmlAttributes(xmlDocument, part, partAttributes) {
        if (partAttributes.length) return partAttributes[0];
        const measure = xmlDocument.documentElement.localName === "score-timewise"
            ? part
            : getXmlChild(part, "measure");
        if (!measure) throw new Error("Cannot configure an instrument with no measures.");
        const attributes = createMusicXmlElement(xmlDocument, "attributes");
        const firstMusicElement = Array.from(measure.children).find(element =>
            ["note", "backup", "forward", "barline"].includes(element.localName)
        );
        measure.insertBefore(attributes, firstMusicElement || null);
        return attributes;
    }

    function updateMusicXmlClef(xmlDocument, parts, staff, staffCount) {
        const partAttributes = parts.flatMap(part =>
            getMusicXmlPartAttributes(xmlDocument, part)
        );
        const clefs = partAttributes.flatMap(attributes => getXmlChildren(attributes, "clef"));
        const matches = clefs.filter(clef =>
            clef.getAttribute("number") === staff.staffNumber ||
            (staff.staffNumber === "1" && !clef.hasAttribute("number"))
        );
        const targets = matches.length
            ? matches
            : [createMusicXmlElement(xmlDocument, "clef")];
        for (const clef of targets) {
            if (!clef.parentElement) {
                if (staffCount > 1) clef.setAttribute("number", staff.staffNumber);
                const attributes = getOrCreateMusicXmlAttributes(
                    xmlDocument,
                    parts[0],
                    getMusicXmlPartAttributes(xmlDocument, parts[0])
                );
                insertBeforeFirstMusicXmlChild(
                    attributes,
                    clef,
                    ["staff-details", "transpose", "measure-style"]
                );
            }
            setXmlTextChild(clef, "sign", staff.clef.sign, ["line", "clef-octave-change"]);
            setXmlTextChild(
                clef,
                "line",
                staff.clef.line,
                "clef-octave-change"
            );
            setXmlTextChild(
                clef,
                "clef-octave-change",
                staff.clef.octaveChange || null
            );
        }
    }

    function normalizeMusicXmlNumber(value) {
        const normalized = Math.round(value * 1e8) / 1e8;
        return Object.is(normalized, -0) ? 0 : normalized;
    }

    function transposeMusicXmlPitch(step, alter, octave, diatonic, chromatic) {
        const sourceStepIndex = pitchSteps.indexOf(step);
        if (sourceStepIndex < 0 || !Number.isInteger(octave) ||
            !Number.isInteger(diatonic) || !Number.isFinite(chromatic)) {
            throw new Error("Cannot transpose a MusicXML pitch with invalid pitch data.");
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

    function getMusicXmlKeyAlteration(step, fifths) {
        if (fifths > 0) return sharpOrder.slice(0, fifths).includes(step) ? 1 : 0;
        if (fifths < 0) return flatOrder.slice(0, -fifths).includes(step) ? -1 : 0;
        return 0;
    }

    function transposeMusicXmlKey(key, diatonic, chromatic) {
        if (diatonic === 0 && chromatic === 0) return;
        const fifthsElement = getXmlChild(key, "fifths");
        const fifths = Number(fifthsElement?.textContent);
        if (!fifthsElement || !Number.isInteger(fifths) || !keyTonicsByFifths.has(fifths)) {
            throw new Error("Cannot transpose a non-standard MusicXML key signature.");
        }

        const mode = getXmlChild(key, "mode")?.textContent.trim().toLowerCase() || "major";
        const modeOffset = keyModeOffsets.get(mode);
        if (!modeOffset) {
            throw new Error(`Cannot transpose the unsupported MusicXML key mode "${mode}".`);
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
            throw new Error("The transposed key signature is outside the standard MusicXML range.");
        }
        fifthsElement.textContent = String(targetFifths);
    }

    function getMusicXmlTransposeValue(transpose, name) {
        const value = Number(getXmlChild(transpose, name)?.textContent || 0);
        if (!Number.isFinite(value) || (name === "diatonic" && !Number.isInteger(value))) {
            throw new Error("The existing MusicXML instrument transposition is invalid.");
        }
        return value;
    }

    function getMusicXmlStaffTranspose(partAttributes, staffNumber) {
        const transposes = partAttributes.flatMap(attributes =>
            getXmlChildren(attributes, "transpose")
        );
        const transpose = transposes.find(item =>
            item.getAttribute("number") === staffNumber
        ) || transposes.find(item => !item.hasAttribute("number"));
        return {
            diatonic: getMusicXmlTransposeValue(transpose, "diatonic"),
            chromatic: getMusicXmlTransposeValue(transpose, "chromatic")
        };
    }

    function sameMusicXmlInterval(first, second) {
        return first.diatonic === second.diatonic &&
            Math.abs(first.chromatic - second.chromatic) < 1e-8;
    }

    function transposeMusicXmlKeyAttributes(attributes, staves, deltas) {
        const keys = getXmlChildren(attributes, "key");
        const numberedStaffs = new Set(keys
            .map(key => key.getAttribute("number"))
            .filter(Boolean));

        for (const key of keys) {
            const staffNumber = key.getAttribute("number");
            if (staffNumber) {
                const delta = deltas.get(staffNumber);
                if (delta) {
                    transposeMusicXmlKey(key, delta.diatonic, delta.chromatic);
                }
                continue;
            }

            const affectedStaves = staves.filter(staff =>
                !numberedStaffs.has(staff.staffNumber)
            );
            if (!affectedStaves.length) continue;
            const intervals = affectedStaves.map(staff => deltas.get(staff.staffNumber));
            const sharedInterval = intervals.every(interval =>
                sameMusicXmlInterval(interval, intervals[0])
            );
            if (sharedInterval) {
                transposeMusicXmlKey(
                    key,
                    intervals[0].diatonic,
                    intervals[0].chromatic
                );
                continue;
            }

            for (const staff of affectedStaves) {
                const delta = deltas.get(staff.staffNumber);
                const staffKey = key.cloneNode(true);
                staffKey.setAttribute("number", staff.staffNumber);
                transposeMusicXmlKey(staffKey, delta.diatonic, delta.chromatic);
                attributes.insertBefore(staffKey, key);
            }
            key.remove();
        }
    }

    function getMusicXmlKeyFifths(attributes, staffNumber) {
        const keys = getXmlChildren(attributes, "key");
        const key = keys.find(item => item.getAttribute("number") === staffNumber) ||
            keys.find(item => !item.hasAttribute("number"));
        if (!key) return null;
        const fifths = Number(getXmlChild(key, "fifths")?.textContent);
        if (!Number.isInteger(fifths) || !keyTonicsByFifths.has(fifths)) {
            throw new Error("Cannot transpose notes with a non-standard MusicXML key signature.");
        }
        return fifths;
    }

    function transposeMusicXmlNote(note, delta, fifths) {
        const pitch = getXmlChild(note, "pitch");
        if (!pitch) return;

        const stepElement = getXmlChild(pitch, "step");
        const octaveElement = getXmlChild(pitch, "octave");
        const alterElement = getXmlChild(pitch, "alter");
        const step = stepElement?.textContent.trim().toUpperCase();
        const octave = Number(octaveElement?.textContent);
        const alter = Number(alterElement?.textContent || 0);
        if (!Number.isFinite(alter)) {
            throw new Error("Cannot transpose a MusicXML note with an invalid alteration.");
        }
        const target = transposeMusicXmlPitch(
            step,
            alter,
            octave,
            delta.diatonic,
            delta.chromatic
        );
        const keyAlteration = getMusicXmlKeyAlteration(target.step, fifths);
        if (!accidentalNames.has(target.alter) &&
            Math.abs(target.alter - keyAlteration) >= 1e-8) {
            throw new Error("The transposed note requires an unsupported accidental.");
        }

        stepElement.textContent = target.step;
        octaveElement.textContent = String(target.octave);
        setXmlTextChild(
            pitch,
            "alter",
            target.alter === 0 && keyAlteration === 0
                ? null
                : String(target.alter),
            "octave"
        );
        const accidental = getXmlChild(note, "accidental");
        if (accidental) {
            const accidentalName = accidentalNames.get(target.alter);
            if (!accidentalName) {
                throw new Error("The transposed note's accidental is not supported.");
            }
            accidental.textContent = accidentalName;
        }
    }

    function transposeMusicXmlPart(xmlDocument, parts, staves, deltas) {
        const keyFifthsByStaff = new Map(staves.map(staff => [staff.staffNumber, 0]));
        const timewise = xmlDocument.documentElement.localName === "score-timewise";

        for (const part of parts) {
            const measures = timewise ? [part] : getXmlChildren(part, "measure");
            for (const measure of measures) {
                for (const child of Array.from(measure.children)) {
                    if (child.localName === "attributes") {
                        transposeMusicXmlKeyAttributes(child, staves, deltas);
                        for (const staff of staves) {
                            const delta = deltas.get(staff.staffNumber);
                            if (!delta || (delta.diatonic === 0 && delta.chromatic === 0)) continue;
                            const fifths = getMusicXmlKeyFifths(child, staff.staffNumber);
                            if (fifths !== null) keyFifthsByStaff.set(staff.staffNumber, fifths);
                        }
                    } else if (child.localName === "note") {
                        const staffNumber = getXmlChild(child, "staff")?.textContent.trim() || "1";
                        const delta = deltas.get(staffNumber);
                        if (!delta || (delta.diatonic === 0 && delta.chromatic === 0)) continue;
                        transposeMusicXmlNote(
                            child,
                            delta,
                            keyFifthsByStaff.get(staffNumber) || 0
                        );
                    }
                }
            }
        }
    }

    function updateMusicXmlInstrumentConfiguration(xmlDocument, instrumentName, configuration) {
        if (!updateCurrentMusicXml || !updateSetupInstruments) {
            throw new Error("InstrumentActions must be initialized before configuring an instrument.");
        }
        const root = xmlDocument.documentElement;
        if (!["score-partwise", "score-timewise"].includes(root.localName)) {
            throw new Error("The MusicXML document must use score-partwise or score-timewise format.");
        }
        const settings = validateInstrumentConfiguration(
            instrumentName,
            configuration,
            xmlDocument
        );
        const normalizedName = normalizeInstrumentName(instrumentName);
        const partList = getXmlChild(root, "part-list");
        const matchingParts = getXmlChildren(partList, "score-part").filter(scorePart =>
            normalizeInstrumentName(
                getXmlChild(scorePart, "part-name")?.textContent.trim() ||
                scorePart.getAttribute("id")
            ) === normalizedName
        );
        const staffCounts = new Map();
        for (const staff of settings.staves) {
            staffCounts.set(
                staff.partId,
                Math.max(staffCounts.get(staff.partId) || 0, Number(staff.staffNumber))
            );
        }

        const usedIds = new Set(Array.from(root.getElementsByTagName("*"))
            .map(element => element.getAttribute("id"))
            .filter(Boolean));
        for (const scorePart of matchingParts) {
            const partName = getXmlChild(scorePart, "part-name");
            if (!partName) throw new Error("A score-part is missing its part-name element.");
            partName.textContent = settings.name;
            setXmlTextChild(
                scorePart,
                "part-abbreviation",
                settings.abbreviation,
                ["part-abbreviation-display", "score-instrument"]
            );
            let scoreInstruments = getXmlChildren(scorePart, "score-instrument");
            if (!scoreInstruments.length) {
                const scoreInstrument = createMusicXmlElement(xmlDocument, "score-instrument");
                const partId = scorePart.getAttribute("id");
                let instrumentId = `${partId}-I1`;
                let instrumentNumber = 1;
                while (usedIds.has(instrumentId)) {
                    instrumentId = `${partId}-I${++instrumentNumber}`;
                }
                scoreInstrument.setAttribute("id", instrumentId);
                usedIds.add(instrumentId);
                const firstInstrumentDetail = Array.from(scorePart.children).find(element =>
                    ["player", "midi-device", "midi-instrument"].includes(element.localName)
                );
                scorePart.insertBefore(scoreInstrument, firstInstrumentDetail || null);
                scoreInstruments = [scoreInstrument];
            }
            for (const scoreInstrument of scoreInstruments) {
                setXmlTextChild(
                    scoreInstrument,
                    "instrument-name",
                    settings.sound,
                    ["instrument-abbreviation", "solo", "ensemble", "virtual-instrument"]
                );
            }
        }

        const stavesByPart = new Map();
        for (const staff of settings.staves) {
            const staves = stavesByPart.get(staff.partId) || [];
            staves.push(staff);
            stavesByPart.set(staff.partId, staves);
        }
        for (const [partId, staves] of stavesByPart) {
            const parts = getMusicXmlParts(xmlDocument, partId);
            const partAttributes = parts.flatMap(part =>
                getMusicXmlPartAttributes(xmlDocument, part)
            );
            const deltas = new Map(staves.map(staff => {
                const current = getMusicXmlStaffTranspose(partAttributes, staff.staffNumber);
                return [staff.staffNumber, {
                    diatonic: current.diatonic - staff.transpose.diatonic,
                    chromatic: normalizeMusicXmlNumber(
                        current.chromatic - staff.transpose.chromatic
                    )
                }];
            }));
            if (Array.from(deltas.values()).some(delta =>
                delta.diatonic !== 0 || delta.chromatic !== 0
            )) {
                transposeMusicXmlPart(xmlDocument, parts, staves, deltas);
            }
        }
        for (const [partId, staves] of stavesByPart) {
            const parts = getMusicXmlParts(xmlDocument, partId);
            for (const staff of staves) {
                updateMusicXmlClef(
                    xmlDocument,
                    parts,
                    staff,
                    staffCounts.get(partId) || 1
                );
            }
        }
        for (const [partId, staves] of stavesByPart) {
            const parts = getMusicXmlParts(xmlDocument, partId);
            const partAttributes = parts.flatMap(part =>
                getMusicXmlPartAttributes(xmlDocument, part)
            );
            partAttributes.forEach(attributes => {
                getXmlChildren(attributes, "transpose").forEach(transpose => transpose.remove());
            });
            const activeStaves = staves.filter(({ transpose }) =>
                transpose.diatonic !== 0 || transpose.chromatic !== 0 ||
                transpose.octaveChange !== 0 || transpose.double
            );
            if (!activeStaves.length) continue;
            const targetAttributes = getOrCreateMusicXmlAttributes(
                xmlDocument,
                parts[0],
                getMusicXmlPartAttributes(xmlDocument, parts[0])
            );
            for (const staff of activeStaves) {
                const transpose = staff.transpose;
                const element = createMusicXmlElement(xmlDocument, "transpose");
                if ((staffCounts.get(partId) || 1) > 1) {
                    element.setAttribute("number", staff.staffNumber);
                }
                appendMusicXmlText(element, "diatonic", transpose.diatonic);
                appendMusicXmlText(element, "chromatic", transpose.chromatic);
                if (transpose.octaveChange) {
                    appendMusicXmlText(element, "octave-change", transpose.octaveChange);
                }
                if (transpose.double) {
                    appendMusicXmlText(element, "double", "yes");
                }
                insertBeforeFirstMusicXmlChild(targetAttributes, element, ["measure-style"]);
            }
        }

        updateSetupInstrumentData(xmlDocument);
        return updateCurrentMusicXml(xmlDocument, `Updated instrument settings: ${settings.name}`);
    }

    function getHiddenVoicesByStaff() {
        return Object.fromEntries(Array.from(hiddenVoiceIds, ([staffKey, voices]) => [
            staffKey,
            Array.from(voices)
        ]));
    }

    function getLyricsVisibilityByVoice() {
        return Object.fromEntries(lyricsVisibilityByVoice);
    }

    function updateSetupInstrumentData(xmlDocument) {
        if (typeof updateSetupInstruments !== "function") {
            throw new Error("InstrumentActions must be initialized before updating setup instruments.");
        }
        updateSetupInstruments(
            getMusicXmlInstrumentNames(xmlDocument),
            getMusicXmlVoiceGroups(xmlDocument),
            getHiddenVoicesByStaff(),
            getLyricsVisibilityByVoice()
        );
    }

    function reorderMusicXmlChildren(parent, elementName, orderedIds) {
        const children = getXmlChildren(parent, elementName);
        const childrenById = new Map(children.map(element => [
            element.getAttribute("id"),
            element
        ]));
        if (childrenById.size !== children.length ||
            children.some(element => !childrenById.has(element.getAttribute("id")))) {
            throw new Error(`The MusicXML ${elementName} list contains missing or duplicate IDs.`);
        }
        const orderedChildren = orderedIds
            .filter(id => childrenById.has(id))
            .map(id => childrenById.get(id));
        if (orderedChildren.length !== children.length) {
            throw new Error(`The MusicXML ${elementName} list does not match the part-list.`);
        }
        if (children.every((child, index) => child === orderedChildren[index])) return false;

        let nextChildIndex = 0;
        const reorderedNodes = Array.from(parent.childNodes, node =>
            node.nodeType === Node.ELEMENT_NODE && node.localName === elementName
                ? orderedChildren[nextChildIndex++]
                : node
        );
        const fragment = parent.ownerDocument.createDocumentFragment();
        reorderedNodes.forEach(node => fragment.appendChild(node));
        parent.appendChild(fragment);
        return true;
    }

    function reorderMusicXmlPartList(partList, orderedIds) {
        const scoreParts = getXmlChildren(partList, "score-part");
        const scorePartsById = new Map(scoreParts.map(scorePart => [
            scorePart.getAttribute("id"),
            scorePart
        ]));
        if (scorePartsById.size !== scoreParts.length ||
            orderedIds.length !== scoreParts.length ||
            orderedIds.some(id => !scorePartsById.has(id))) {
            throw new Error("The MusicXML score-part list does not match the requested order.");
        }

        const partGroups = [];
        const activeGroups = [];
        let scorePartIndex = 0;
        for (const node of Array.from(partList.childNodes)) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            if (node.localName === "score-part") {
                scorePartIndex++;
                continue;
            }
            if (node.localName !== "part-group") continue;

            const type = node.getAttribute("type");
            if (type === "start") {
                const group = {
                    number: node.getAttribute("number"),
                    startNode: node,
                    startIndex: scorePartIndex,
                    depth: activeGroups.length
                };
                activeGroups.push(group);
                partGroups.push(group);
            } else if (type === "stop") {
                const group = activeGroups.pop();
                if (!group || group.number !== node.getAttribute("number")) {
                    throw new Error("The MusicXML part-group declarations are not properly nested.");
                }
                group.stopNode = node;
                group.endIndex = scorePartIndex - 1;
            } else {
                throw new Error("A MusicXML part-group has an invalid type.");
            }
        }
        if (activeGroups.length) {
            throw new Error("The MusicXML part-group declarations are incomplete.");
        }

        const orderedIndexById = new Map(orderedIds.map((id, index) => [id, index]));
        const startsAt = Array.from({ length: scoreParts.length + 1 }, () => []);
        const stopsAt = Array.from({ length: scoreParts.length + 1 }, () => []);
        for (const group of partGroups) {
            const memberIds = scoreParts
                .slice(group.startIndex, group.endIndex + 1)
                .map(scorePart => scorePart.getAttribute("id"));
            const memberIndexes = memberIds.map(id => orderedIndexById.get(id));
            let startIndex;
            let stopIndex;
            if (!memberIndexes.length) {
                group.empty = true;
                startIndex = Math.min(group.startIndex, scoreParts.length);
                if (startIndex < scoreParts.length) {
                    startIndex = orderedIndexById.get(scoreParts[startIndex].getAttribute("id"));
                }
                stopIndex = startIndex;
            } else {
                startIndex = memberIndexes.reduce((minimum, index) => Math.min(minimum, index));
                const endIndex = memberIndexes.reduce((maximum, index) => Math.max(maximum, index));
                if (endIndex - startIndex + 1 !== memberIndexes.length) {
                    throw new Error("The requested order would split a MusicXML part group.");
                }
                stopIndex = endIndex + 1;
            }
            startsAt[startIndex].push(group);
            if (!group.empty) stopsAt[stopIndex].push(group);
        }

        const reorderedElements = [];
        for (let index = 0; index <= scoreParts.length; index++) {
            stopsAt[index]
                .sort((left, right) => right.depth - left.depth)
                .forEach(group => reorderedElements.push(group.stopNode));
            startsAt[index]
                .sort((left, right) => left.depth - right.depth)
                .forEach(group => reorderedElements.push(group.startNode));
            startsAt[index]
                .filter(group => group.empty)
                .sort((left, right) => right.depth - left.depth)
                .forEach(group => reorderedElements.push(group.stopNode));
            if (index < scoreParts.length) {
                reorderedElements.push(scorePartsById.get(orderedIds[index]));
            }
        }

        let nextElementIndex = 0;
        const reorderedNodes = Array.from(partList.childNodes, node =>
            node.nodeType === Node.ELEMENT_NODE &&
                (node.localName === "score-part" || node.localName === "part-group")
                ? reorderedElements[nextElementIndex++]
                : node
        );
        if (Array.from(partList.childNodes).every((node, index) => node === reorderedNodes[index])) {
            return false;
        }

        const fragment = partList.ownerDocument.createDocumentFragment();
        reorderedNodes.forEach(node => fragment.appendChild(node));
        partList.appendChild(fragment);
        return true;
    }

    async function reorderMusicXmlInstruments(xmlDocument, orderedNames) {
        if (!Array.isArray(orderedNames) ||
            !orderedNames.every(name => typeof name === "string" && name.trim())) {
            throw new TypeError("InstrumentActions.reorderInstruments requires a list of instrument names.");
        }
        if (!updateCurrentMusicXml || !updateSetupInstruments) {
            throw new Error("InstrumentActions must be initialized before reordering instruments.");
        }
        const root = xmlDocument.documentElement;
        if (!["score-partwise", "score-timewise"].includes(root.localName)) {
            throw new Error("The MusicXML document must use score-partwise or score-timewise format.");
        }

        const partList = getXmlChild(root, "part-list");
        if (!partList) throw new Error("The MusicXML document does not contain a part-list.");
        const scoreParts = getXmlChildren(partList, "score-part");
        const groups = new Map();
        for (const scorePart of scoreParts) {
            const name = getXmlChild(scorePart, "part-name")?.textContent.trim() ||
                scorePart.getAttribute("id");
            const key = normalizeInstrumentName(name);
            if (!groups.has(key)) groups.set(key, []);
            const partId = scorePart.getAttribute("id");
            if (!partId) throw new Error("A score-part is missing its ID.");
            groups.get(key).push(partId);
        }

        const normalizedOrder = orderedNames.map(normalizeInstrumentName);
        const expectedOrder = Array.from(groups.keys());
        if (normalizedOrder.length !== expectedOrder.length ||
            new Set(normalizedOrder).size !== normalizedOrder.length ||
            normalizedOrder.some(name => !groups.has(name))) {
            throw new Error("The instrument order does not match the instruments in the score.");
        }
        const orderedPartIds = normalizedOrder.flatMap(name => groups.get(name));
        const partIds = new Set(orderedPartIds);

        const rootParts = root.localName === "score-partwise"
            ? getXmlChildren(root, "part")
            : getXmlChildren(root, "measure").flatMap(measure =>
                getXmlChildren(measure, "part")
            );
        if (rootParts.some(part => !partIds.has(part.getAttribute("id")))) {
            throw new Error("The score contains a part that is missing from the part-list.");
        }
        if (root.localName === "score-partwise" &&
            (rootParts.length !== orderedPartIds.length ||
                new Set(rootParts.map(part => part.getAttribute("id"))).size !== rootParts.length)) {
            throw new Error("The score parts do not match the part-list.");
        }

        let changed = reorderMusicXmlPartList(partList, orderedPartIds);
        if (root.localName === "score-partwise") {
            changed = reorderMusicXmlChildren(root, "part", orderedPartIds) || changed;
        } else {
            for (const measure of getXmlChildren(root, "measure")) {
                changed = reorderMusicXmlChildren(measure, "part", orderedPartIds) || changed;
            }
        }
        if (!changed) return true;

        const rendered = await updateCurrentMusicXml(xmlDocument, "Reordered instruments");
        updateSetupInstrumentData(xmlDocument);
        return rendered;
    }

    function getXmlPartAncestor(element) {
        for (let current = element; current; current = current.parentElement) {
            if (current.localName === "part") return current;
        }
        return null;
    }

    function getMeasureDuration(sourcePart) {
        let cursor = 0;
        let maximum = 0;

        for (const element of Array.from(sourcePart?.children || [])) {
            const duration = Number(getXmlChild(element, "duration")?.textContent);
            if (!Number.isFinite(duration) || duration <= 0) continue;

            if (element.localName === "note") {
                if (!getXmlChild(element, "grace") && !getXmlChild(element, "chord")) {
                    cursor += duration;
                }
            } else if (element.localName === "backup") {
                cursor = Math.max(0, cursor - duration);
            } else if (element.localName === "forward") {
                cursor += duration;
            }
            maximum = Math.max(maximum, cursor);
        }

        return maximum;
    }

    function getTimeSignatureDuration(time, divisions) {
        if (!time) return divisions * 4;
        const beats = getXmlChildren(time, "beats");
        const beatTypes = getXmlChildren(time, "beat-type");
        if (beats.length === 0 || beats.length !== beatTypes.length) return divisions * 4;

        let quarterNotes = 0;
        for (let index = 0; index < beats.length; index++) {
            const numerator = beats[index].textContent.trim()
                .split("+")
                .map(Number)
                .reduce((sum, value) => sum + value, 0);
            const denominator = Number(beatTypes[index].textContent);
            if (Number.isFinite(numerator) && denominator > 0) {
                quarterNotes += numerator * 4 / denominator;
            }
        }
        return Math.max(1, Math.round(divisions * (quarterNotes || 4)));
    }

    function validateAddedInstrumentDefaults(defaults) {
        const allowedClefSigns = new Set(["G", "F", "C", "percussion", "TAB", "jianpu", "none"]);
        if (!defaults || typeof defaults !== "object" ||
            typeof defaults.abbreviation !== "string" ||
            typeof defaults.sound !== "string" ||
            !defaults.abbreviation.trim() || !defaults.sound.trim() ||
            !Array.isArray(defaults.staves) || !defaults.staves.length ||
            defaults.staffCount !== defaults.staves.length) {
            throw new TypeError("Instrument defaults must include an abbreviation, sound, and staff settings.");
        }

        const staves = defaults.staves.map((staff, index) => {
            const clef = staff?.clef;
            const transpose = staff?.transpose;
            if (!clef || !allowedClefSigns.has(clef.sign) ||
                (clef.line !== null &&
                    (!Number.isInteger(clef.line) || clef.line < 1 || clef.line > 5)) ||
                (["G", "F", "C"].includes(clef.sign) && clef.line === null) ||
                !Number.isInteger(clef.octaveChange) || Math.abs(clef.octaveChange) > 2 ||
                !transpose ||
                !Number.isInteger(transpose.diatonic) ||
                !Number.isFinite(transpose.chromatic) ||
                !Number.isInteger(transpose.octaveChange) ||
                Math.abs(transpose.octaveChange) > 4 ||
                typeof transpose.double !== "boolean") {
                throw new TypeError(`The default clef or transposition for staff ${index + 1} is invalid.`);
            }
            return {
                clef: {
                    sign: clef.sign,
                    line: clef.line,
                    octaveChange: clef.octaveChange
                },
                transpose: {
                    diatonic: transpose.diatonic,
                    chromatic: transpose.chromatic,
                    octaveChange: transpose.octaveChange,
                    double: transpose.double
                }
            };
        });

        return {
            abbreviation: defaults.abbreviation.trim(),
            sound: defaults.sound.trim(),
            staffCount: defaults.staffCount,
            staves
        };
    }

    function populateInstrumentPartMeasure(xmlDocument, destinationPart, sourcePart, index, state, defaults) {
        const sourceAttributes = getXmlChildren(sourcePart, "attributes");
        for (const attributes of sourceAttributes) {
            const sourceDivisions = getXmlChild(attributes, "divisions");
            const divisions = Number(sourceDivisions?.textContent);
            if (Number.isFinite(divisions) && divisions > 0) state.divisions = divisions;
            const sourceTime = getXmlChild(attributes, "time");
            if (sourceTime) state.time = sourceTime;
        }

        const newAttributes = createMusicXmlElement(xmlDocument, "attributes");
        if (index === 0 || sourceAttributes.some(attributes =>
            getXmlChild(attributes, "divisions")
        )) {
            appendMusicXmlText(newAttributes, "divisions", state.divisions);
        }
        for (const attributes of sourceAttributes) {
            for (const attributeName of ["key", "time"]) {
                const sourceElement = getXmlChild(attributes, attributeName);
                if (sourceElement) {
                    const copy = sourceElement.cloneNode(true);
                    copy.removeAttribute("number");
                    newAttributes.appendChild(copy);
                }
            }
        }
        if (index === 0) {
            appendMusicXmlText(newAttributes, "staves", defaults.staffCount);
            defaults.staves.forEach((staff, staffIndex) => {
                const clefElement = createMusicXmlElement(xmlDocument, "clef");
                if (defaults.staffCount > 1) {
                    clefElement.setAttribute("number", String(staffIndex + 1));
                }
                appendMusicXmlText(clefElement, "sign", staff.clef.sign);
                if (staff.clef.line !== null) {
                    appendMusicXmlText(clefElement, "line", staff.clef.line);
                }
                if (staff.clef.octaveChange) {
                    appendMusicXmlText(clefElement, "clef-octave-change", staff.clef.octaveChange);
                }
                newAttributes.appendChild(clefElement);
            });
            defaults.staves.forEach((staff, staffIndex) => {
                const transpose = createMusicXmlElement(xmlDocument, "transpose");
                if (defaults.staffCount > 1) {
                    transpose.setAttribute("number", String(staffIndex + 1));
                }
                appendMusicXmlText(transpose, "diatonic", staff.transpose.diatonic);
                appendMusicXmlText(transpose, "chromatic", staff.transpose.chromatic);
                if (staff.transpose.octaveChange) {
                    appendMusicXmlText(transpose, "octave-change", staff.transpose.octaveChange);
                }
                if (staff.transpose.double) appendMusicXmlText(transpose, "double", "yes");
                newAttributes.appendChild(transpose);
            });
        }
        if (newAttributes.children.length > 0) destinationPart.appendChild(newAttributes);

        const duration = getMeasureDuration(sourcePart) ||
            getTimeSignatureDuration(state.time, state.divisions);
        defaults.staves.forEach((staff, staffIndex) => {
            const note = createMusicXmlElement(xmlDocument, "note");
            const rest = createMusicXmlElement(xmlDocument, "rest");
            rest.setAttribute("measure", "yes");
            note.appendChild(rest);
            appendMusicXmlText(note, "duration", Math.max(1, Math.round(duration)));
            appendMusicXmlText(note, "voice", "1");
            appendMusicXmlText(note, "type", "whole");
            appendMusicXmlText(note, "staff", staffIndex + 1);
            destinationPart.appendChild(note);
        });

        for (const barline of getXmlChildren(sourcePart, "barline")) {
            destinationPart.appendChild(barline.cloneNode(true));
        }
    }

    function addInstrumentToMusicXml(xmlDocument, name, defaults) {
        if (!updateCurrentMusicXml || !updateSetupInstruments) {
            throw new Error("InstrumentActions must be initialized before adding an instrument.");
        }
        defaults = validateAddedInstrumentDefaults(defaults);
        const root = xmlDocument.documentElement;
        if (!["score-partwise", "score-timewise"].includes(root.localName)) {
            throw new Error("The MusicXML document must use score-partwise or score-timewise format.");
        }

        const partList = getXmlChild(root, "part-list");
        if (!partList) throw new Error("The MusicXML document does not contain a part-list.");
        if (getMusicXmlInstrumentNames(xmlDocument).includes(name)) {
            throw new Error(`${name} is already present in the MusicXML score.`);
        }
        const timewiseMeasures = root.localName === "score-timewise"
            ? getXmlChildren(root, "measure")
            : null;
        if (timewiseMeasures && timewiseMeasures.length === 0) {
            throw new Error("The timewise MusicXML document does not contain any measures.");
        }

        const usedIds = new Set(Array.from(root.getElementsByTagName("*"))
            .map(element => element.getAttribute("id"))
            .filter(Boolean));
        let idNumber = 1;
        while (usedIds.has(`P${idNumber}`)) idNumber++;
        const partId = `P${idNumber}`;
        let instrumentId = `${partId}-I1`;
        let instrumentNumber = 1;
        while (usedIds.has(instrumentId)) {
            instrumentId = `${partId}-I${++instrumentNumber}`;
        }

        const scorePart = createMusicXmlElement(xmlDocument, "score-part");
        scorePart.setAttribute("id", partId);
        appendMusicXmlText(scorePart, "part-name", name);
        appendMusicXmlText(scorePart, "part-abbreviation", defaults.abbreviation);
        const scoreInstrument = createMusicXmlElement(xmlDocument, "score-instrument");
        scoreInstrument.setAttribute("id", instrumentId);
        appendMusicXmlText(scoreInstrument, "instrument-name", defaults.sound);
        scorePart.appendChild(scoreInstrument);
        partList.appendChild(scorePart);

        if (root.localName === "score-partwise") {
            const sourceParts = getXmlChildren(root, "part");
            const sourcePart = sourceParts.reduce((longest, candidate) =>
                getXmlChildren(candidate, "measure").length >
                getXmlChildren(longest, "measure").length ? candidate : longest,
            sourceParts[0] || null);
            const sourceMeasures = getXmlChildren(sourcePart, "measure");
            const newPart = createMusicXmlElement(xmlDocument, "part");
            newPart.setAttribute("id", partId);
            const state = { divisions: 1, time: null };
            const measures = sourceMeasures.length ? sourceMeasures : [null];

            measures.forEach((sourceMeasure, index) => {
                const measure = createMusicXmlElement(xmlDocument, "measure");
                measure.setAttribute("number", sourceMeasure?.getAttribute("number") || String(index + 1));
                for (const attribute of ["implicit", "non-controlling", "width"]) {
                    if (sourceMeasure?.hasAttribute(attribute)) {
                        measure.setAttribute(attribute, sourceMeasure.getAttribute(attribute));
                    }
                }
                populateInstrumentPartMeasure(
                    xmlDocument,
                    measure,
                    sourceMeasure,
                    index,
                    state,
                    defaults
                );
                newPart.appendChild(measure);
            });
            root.appendChild(newPart);
        } else {
            const measures = timewiseMeasures;
            const state = { divisions: 1, time: null };
            const sourceMeasure = measures[0];
            const sourcePart = getXmlChildren(sourceMeasure, "part")[0] || null;
            for (let index = 0; index < measures.length; index++) {
                const measure = measures[index];
                const sourcePartInMeasure = getXmlChildren(measure, "part")[0] || sourcePart;
                const newPart = createMusicXmlElement(xmlDocument, "part");
                newPart.setAttribute("id", partId);
                populateInstrumentPartMeasure(
                    xmlDocument,
                    newPart,
                    sourcePartInMeasure,
                    index,
                    state,
                    defaults
                );
                measure.appendChild(newPart);
            }
        }

        const rendered = updateCurrentMusicXml(xmlDocument, `Added instrument: ${name}`);
        updateSetupInstrumentData(xmlDocument);
        return rendered;
    }

    async function deleteInstrumentFromMusicXml(xmlDocument, instrumentName) {
        if (!updateCurrentMusicXml || !updateSetupInstruments) {
            throw new Error("InstrumentActions must be initialized before removing an instrument.");
        }
        const root = xmlDocument.documentElement;
        if (!["score-partwise", "score-timewise"].includes(root.localName)) {
            throw new Error("The MusicXML document must use score-partwise or score-timewise format.");
        }
        const partList = getXmlChild(root, "part-list");
        if (!partList) throw new Error("The MusicXML document does not contain a part-list.");

        const scoreParts = getXmlChildren(partList, "score-part");
        const matchingScoreParts = scoreParts.filter(scorePart =>
            normalizeInstrumentName(
                getXmlChild(scorePart, "part-name")?.textContent.trim() ||
                scorePart.getAttribute("id")
            ) === normalizeInstrumentName(instrumentName)
        );
        if (!matchingScoreParts.length) {
            throw new Error(`Could not find ${instrumentName} in the MusicXML score.`);
        }
        if (matchingScoreParts.some(scorePart => !scorePart.getAttribute("id"))) {
            throw new Error("Cannot remove an instrument with a score-part missing its ID.");
        }
        if (matchingScoreParts.length === scoreParts.length) {
            throw new Error("The last instrument in the score cannot be removed.");
        }

        const partIds = new Set(matchingScoreParts.map(scorePart =>
            scorePart.getAttribute("id")
        ));
        matchingScoreParts.forEach(scorePart => scorePart.remove());
        if (root.localName === "score-timewise") {
            for (const measure of getXmlChildren(root, "measure")) {
                getXmlChildren(measure, "part")
                    .filter(part => partIds.has(part.getAttribute("id")))
                    .forEach(part => part.remove());
            }
        } else {
            getXmlChildren(root, "part")
                .filter(part => partIds.has(part.getAttribute("id")))
                .forEach(part => part.remove());
        }

        for (const [staffKey] of hiddenVoiceIds) {
            const [partId] = JSON.parse(staffKey);
            if (partIds.has(partId)) hiddenVoiceIds.delete(staffKey);
        }
        for (const voiceKey of lyricsVisibilityByVoice.keys()) {
            const [partId] = JSON.parse(voiceKey);
            if (partIds.has(partId)) lyricsVisibilityByVoice.delete(voiceKey);
        }

        const rendered = await updateCurrentMusicXml(
            xmlDocument,
            `Removed instrument: ${instrumentName}`
        );
        updateSetupInstrumentData(xmlDocument);
        return rendered;
    }

    function prepareHiddenInstrumentStaves(xmlDocument) {
        const voiceGroups = getMusicXmlVoiceGroups(xmlDocument);
        const fullyHiddenStaves = new Set();
        for (const staves of Object.values(voiceGroups)) {
            for (const staff of staves) {
                const hiddenVoices = hiddenVoiceIds.get(
                    getMusicXmlStaffKey(staff.partId, staff.staffNumber)
                );
                if (staff.voices.length > 0 &&
                    staff.voices.every(voice => hiddenVoices?.has(voice))) {
                    fullyHiddenStaves.add(
                        getMusicXmlStaffKey(staff.partId, staff.staffNumber)
                    );
                }
            }
        }
        const measures = osmd.GraphicSheet.measureList.flat(Infinity);
        const staffs = [...new Set(measures.map(measure => measure.parentStaff).filter(Boolean))];
        const hiddenStaffs = staffs.filter(staff => {
            return fullyHiddenStaves.has(getMusicXmlStaffKey(
                staff.parentInstrument?.idString,
                staff.id || "1"
            ));
        });
        const hideEntireScore = staffs.length > 0 && hiddenStaffs.length === staffs.length;

        for (const staff of staffs) {
            const staffKey = getMusicXmlStaffKey(
                staff.parentInstrument?.idString,
                staff.id || "1"
            );
            staff.Visible = hideEntireScore || !fullyHiddenStaves.has(staffKey);
        }
        return hideEntireScore;
    }

    function applyHiddenVoiceVisibility() {
        if (hiddenVoiceIds.size === 0 && lyricsVisibilityByVoice.size === 0) return;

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

        const hiddenLyricWords = new Set();
        for (const measure of osmd.GraphicSheet.measureList.flat(Infinity)) {
            for (const staffEntry of measure.staffEntries || []) {
                for (const voiceEntry of staffEntry.graphicalVoiceEntries || []) {
                    for (const graphicalNote of voiceEntry.notes || []) {
                        const sourceNote = graphicalNote.sourceNote?.SourceXmlElement;
                        const part = getXmlPartAncestor(sourceNote);
                        if (!sourceNote || !part) continue;
                        const partId = part.getAttribute("id");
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
                    const part = getXmlPartAncestor(sourceNote);
                    const partId = part?.getAttribute("id") ||
                        sourceVoiceEntry?.parentSourceStaffEntry?.parentStaff
                            ?.parentInstrument?.idString;
                    if (!partId) continue;
                    const staffNumber = sourceNote
                        ? getXmlChild(sourceNote, "staff")?.textContent.trim() || "1"
                        : String(sourceVoiceEntry?.parentSourceStaffEntry?.parentStaff?.id || "1");
                    const voiceId = sourceNote
                        ? getXmlChild(sourceNote, "voice")?.textContent.trim() || "1"
                        : String(sourceVoiceEntry?.parentVoice?.voiceId || "1");
                    if (shouldRenderLyrics(
                        partId,
                        staffNumber,
                        voiceId,
                        lyric.lyricsEntry?.verseNumber || "1"
                    )) continue;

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

    async function setMusicXmlVoiceVisibility(partId, staffNumber, voiceId, hidden) {
        const xmlDocument = getCurrentMusicXmlDocument();
        if (!xmlDocument) throw new Error("Open a MusicXML file before hiding a voice.");

        const staffKey = getMusicXmlStaffKey(partId, staffNumber);
        const normalizedVoiceId = String(voiceId);
        const wasHidden = hiddenVoiceIds.get(staffKey)?.has(normalizedVoiceId) || false;
        if (wasHidden === hidden) return true;

        if (hidden) {
            let voices = hiddenVoiceIds.get(staffKey);
            if (!voices) {
                voices = new Set();
                hiddenVoiceIds.set(staffKey, voices);
            }
            voices.add(normalizedVoiceId);
        } else {
            const voices = hiddenVoiceIds.get(staffKey);
            voices?.delete(normalizedVoiceId);
            if (voices?.size === 0) hiddenVoiceIds.delete(staffKey);
        }

        if (!await renderMusicXmlDocument(xmlDocument, true)) {
            if (wasHidden) {
                let voices = hiddenVoiceIds.get(staffKey);
                if (!voices) {
                    voices = new Set();
                    hiddenVoiceIds.set(staffKey, voices);
                }
                voices.add(normalizedVoiceId);
            } else {
                const voices = hiddenVoiceIds.get(staffKey);
                voices?.delete(normalizedVoiceId);
                if (voices?.size === 0) hiddenVoiceIds.delete(staffKey);
            }
            throw new Error("The partition could not be refreshed after changing voice visibility.");
        }

        updateSetupInstrumentData(xmlDocument);
        return true;
    }

    async function setMusicXmlVoiceLyricsVisibility(partId, staffNumber, voiceId, visibility) {
        const xmlDocument = getCurrentMusicXmlDocument();
        if (!xmlDocument) throw new Error("Open a MusicXML file before changing lyric visibility.");

        const voiceKey = getMusicXmlVoiceKey(partId, staffNumber, voiceId);
        const previousVisibility = lyricsVisibilityByVoice.get(voiceKey) || "all";
        if (previousVisibility === visibility) return true;

        if (visibility === "all") {
            lyricsVisibilityByVoice.delete(voiceKey);
        } else {
            lyricsVisibilityByVoice.set(voiceKey, visibility);
        }

        if (!await renderMusicXmlDocument(xmlDocument, true)) {
            if (previousVisibility === "all") {
                lyricsVisibilityByVoice.delete(voiceKey);
            } else {
                lyricsVisibilityByVoice.set(voiceKey, previousVisibility);
            }
            throw new Error("The partition could not be refreshed after changing lyric visibility.");
        }

        updateSetupInstrumentData(xmlDocument);
        return true;
    }

    function initialize(dependencies) {
        if (!dependencies ||
            typeof dependencies.updateMusicXml !== "function" ||
            typeof dependencies.updateSetupInstruments !== "function" ||
            typeof dependencies.getCurrentMusicXmlDocument !== "function" ||
            typeof dependencies.renderMusicXmlDocument !== "function" ||
            !dependencies.osmd) {
            throw new TypeError("InstrumentActions.initialize requires MusicXML, setup, and rendering actions.");
        }
        updateCurrentMusicXml = dependencies.updateMusicXml;
        updateSetupInstruments = dependencies.updateSetupInstruments;
        getCurrentMusicXmlDocument = dependencies.getCurrentMusicXmlDocument;
        renderMusicXmlDocument = dependencies.renderMusicXmlDocument;
        osmd = dependencies.osmd;
    }

    function getCurrentDocument(action) {
        if (!getCurrentMusicXmlDocument) {
            throw new Error("InstrumentActions must be initialized before managing instruments.");
        }
        const xmlDocument = getCurrentMusicXmlDocument();
        if (!xmlDocument) throw new Error(`Open a MusicXML file before ${action}.`);
        return xmlDocument;
    }

    window.InstrumentActions = Object.freeze({
        initialize,
        addInstrument(name, defaults) {
            if (typeof name !== "string" || !name.trim()) {
                throw new TypeError("InstrumentActions.addInstrument requires an instrument name.");
            }
            return addInstrumentToMusicXml(
                getCurrentDocument("adding an instrument").cloneNode(true),
                name.trim(),
                defaults
            );
        },
        deleteInstrument(name) {
            if (typeof name !== "string" || !name.trim()) {
                throw new TypeError("InstrumentActions.deleteInstrument requires an instrument name.");
            }
            return deleteInstrumentFromMusicXml(
                getCurrentDocument("removing an instrument").cloneNode(true),
                name.trim()
            );
        },
        reorderInstruments(orderedNames) {
            return reorderMusicXmlInstruments(
                getCurrentDocument("reordering instruments").cloneNode(true),
                orderedNames
            );
        },
        getInstrumentConfiguration(name) {
            if (typeof name !== "string" || !name.trim()) {
                throw new TypeError("InstrumentActions.getInstrumentConfiguration requires an instrument name.");
            }
            return getMusicXmlInstrumentConfiguration(
                getCurrentDocument("configuring an instrument"),
                name.trim()
            );
        },
        updateInstrumentConfiguration(name, configuration) {
            if (typeof name !== "string" || !name.trim()) {
                throw new TypeError("InstrumentActions.updateInstrumentConfiguration requires an instrument name.");
            }
            return updateMusicXmlInstrumentConfiguration(
                getCurrentDocument("configuring an instrument").cloneNode(true),
                name.trim(),
                configuration
            );
        },
        setVoiceVisibility(partId, staffNumber, voiceId, hidden) {
            if (typeof partId !== "string" || !partId.trim() ||
                typeof staffNumber !== "string" || !staffNumber.trim() ||
                typeof voiceId !== "string" || !voiceId.trim() ||
                typeof hidden !== "boolean") {
                throw new TypeError("InstrumentActions.setVoiceVisibility requires a part ID, staff number, voice ID, and visibility state.");
            }
            if (!getCurrentMusicXmlDocument) {
                throw new Error("InstrumentActions must be initialized before changing voice visibility.");
            }
            return setMusicXmlVoiceVisibility(
                partId.trim(),
                staffNumber.trim(),
                voiceId.trim(),
                hidden
            );
        },
        shouldRenderLyrics,
        setVoiceLyricsVisibility(partId, staffNumber, voiceId, visibility) {
            if (typeof partId !== "string" || !partId.trim() ||
                typeof staffNumber !== "string" || !staffNumber.trim() ||
                typeof voiceId !== "string" || !voiceId.trim() ||
                !["all", "none", "first"].includes(visibility)) {
                throw new TypeError("InstrumentActions.setVoiceLyricsVisibility requires a part ID, staff number, voice ID, and supported visibility.");
            }
            if (!getCurrentMusicXmlDocument) {
                throw new Error("InstrumentActions must be initialized before changing lyric visibility.");
            }
            return setMusicXmlVoiceLyricsVisibility(
                partId.trim(),
                staffNumber.trim(),
                voiceId.trim(),
                visibility
            );
        },
        updateSetupInstrumentData,
        prepareHiddenInstrumentStaves,
        applyHiddenVoiceVisibility,
        resetHiddenVoiceVisibility() {
            hiddenVoiceIds.clear();
            lyricsVisibilityByVoice.clear();
        }
    });
})();
