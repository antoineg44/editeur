"use strict";

(() => {
    const tempo = 100;
    const schedulerInterval = 25;
    const lookAheadSeconds = 0.1;
    let osmd = null;
    let horizontalMenuWindow = null;
    let playScreenFrame = null;
    let playScreenWindow = null;
    let isActive = false;
    let hasRenderedScore = false;
    let isInitialized = false;
    let isPlaying = false;
    let followEnabled = true;
    let metronomeEnabled = false;
    let showMeasureBeat = false;
    let audioContext = null;
    let masterGain = null;
    const instrumentVolumes = new Map();
    const instrumentGainNodes = new Map();
    const mixerPartIds = new Set();
    let playbackEvents = [];
    let durationBeats = 0;
    let playbackStartTime = 0;
    let pausedAtBeat = 0;
    let playFromCurrentEvent = false;
    let cursorEventIndex = 0;
    let nextSoundEventIndex = 0;
    let nextMetronomeBeat = 0;
    let scheduler = null;
    let lastStateUpdate = 0;
    const activeNotes = new Set();

    function currentBeat() {
        if (!isPlaying || !audioContext) return pausedAtBeat;
        return Math.max(0, (audioContext.currentTime - playbackStartTime) * tempo / 60);
    }

    function formatPlaybackTime(seconds) {
        const totalSeconds = Math.max(0, Math.floor(seconds));
        const minutes = Math.floor(totalSeconds / 60);
        return `${minutes}:${String(totalSeconds % 60).padStart(2, "0")}`;
    }

    function formatMeasureBeat(beat, isTotal = false) {
        if (!playbackEvents.length) return "1:1";

        let currentEvent = playbackEvents[0];
        for (const event of playbackEvents) {
            if (event.time > beat) break;
            currentEvent = event;
        }

        const measureStart = currentEvent.time - currentEvent.timeInMeasure;
        const beatInMeasure = isTotal
            ? Math.max(1, Math.ceil(beat - measureStart))
            : Math.floor(Math.max(0, beat - measureStart)) + 1;
        return `${currentEvent.measure}:${beatInMeasure}`;
    }

    function postPlaybackState() {
        if (!horizontalMenuWindow) return;
        const elapsedBeats = currentBeat();
        const elapsedSeconds = elapsedBeats * 60 / tempo;
        const totalSeconds = durationBeats * 60 / tempo;
        horizontalMenuWindow.postMessage({
            channel: "viritura-index-new",
            type: "playback-state",
            loaded: hasRenderedScore && playbackEvents.length > 0,
            playing: isPlaying,
            canStop: isPlaying || pausedAtBeat > 0,
            elapsedSeconds,
            totalSeconds,
            elapsedDisplay: showMeasureBeat
                ? formatMeasureBeat(elapsedBeats)
                : formatPlaybackTime(elapsedSeconds),
            totalDisplay: showMeasureBeat
                ? formatMeasureBeat(durationBeats, true)
                : formatPlaybackTime(totalSeconds),
            showMeasureBeat,
            followEnabled,
            metronomeEnabled
        }, "*");
    }

    function formatPlaybackError(error) {
        console.error("Could not play the MusicXML score.", error);
        window.alert(`Impossible de lire la partition : ${error.message || error}`);
    }

    function getMusicXmlChildren(parent, name) {
        return parent
            ? Array.from(parent.children).filter(element => element.localName === name)
            : [];
    }

    function getMusicXmlChild(parent, name) {
        return getMusicXmlChildren(parent, name)[0] || null;
    }

    function getMusicXmlPartId(note) {
        let part = note?.parentElement;
        while (part && part.localName !== "part") part = part.parentElement;
        return part?.getAttribute("id") || null;
    }

    function getMixerInstruments(xmlDocument) {
        const root = xmlDocument?.documentElement;
        const partList = getMusicXmlChild(root, "part-list");
        const scoreParts = getMusicXmlChildren(partList, "score-part");
        if (scoreParts.length) {
            return scoreParts.map(scorePart => ({
                id: scorePart.getAttribute("id"),
                name: (getMusicXmlChild(scorePart, "part-name")?.textContent ||
                    scorePart.getAttribute("id")).replace(/\s+/g, " ").trim()
            })).filter(instrument => instrument.id && instrument.name);
        }

        const firstMeasure = root?.localName === "score-timewise"
            ? getMusicXmlChild(root, "measure")
            : null;
        const parts = root?.localName === "score-partwise"
            ? getMusicXmlChildren(root, "part")
            : getMusicXmlChildren(firstMeasure, "part");
        return parts.map(part => ({
            id: part.getAttribute("id"),
            name: (getMusicXmlChild(part, "part-name")?.textContent ||
                part.getAttribute("id")).replace(/\s+/g, " ").trim()
        })).filter(instrument => instrument.id && instrument.name);
    }

    function sendMixerState() {
        const xmlDocument = window.PartitionClick?.getMusicXmlDocument();
        const instruments = getMixerInstruments(xmlDocument);
        if (!playScreenWindow || !instruments.length) return;

        mixerPartIds.clear();
        for (const instrument of instruments) {
            mixerPartIds.add(instrument.id);
            if (!instrumentVolumes.has(instrument.id)) {
                instrumentVolumes.set(instrument.id, 1);
            }
        }
        for (const partId of instrumentVolumes.keys()) {
            if (!mixerPartIds.has(partId)) {
                instrumentVolumes.delete(partId);
                instrumentGainNodes.delete(partId);
            }
        }

        playScreenWindow.postMessage({
            channel: "viritura-play-mixer",
            type: "mixer-state",
            instruments: instruments.map(instrument => ({
                ...instrument,
                volume: instrumentVolumes.get(instrument.id) * 100
            }))
        }, "*");
    }

    function handleInstrumentVolumeChange(event, message) {
        if (!mixerPartIds.has(message.partId) ||
            !Number.isFinite(message.volume) ||
            message.volume < 0 || message.volume > 100) {
            console.error("Invalid instrument volume update:", message);
            return;
        }

        const volume = message.volume / 100;
        instrumentVolumes.set(message.partId, volume);
        const gain = instrumentGainNodes.get(message.partId);
        if (gain && audioContext) {
            gain.gain.setTargetAtTime(volume, audioContext.currentTime, 0.015);
        }
    }

    function getMusicXmlNoteSource(note) {
        const candidates = [
            note?.SourceXmlElement,
            note?.sourceNote?.SourceXmlElement,
            note?.SourceNote?.SourceXmlElement
        ];
        return candidates.find(element => element?.localName === "note") || null;
    }

    function getMusicXmlTieDetails(note) {
        const ties = getMusicXmlChildren(note, "tie");
        if (!ties.length) return null;

        const pitch = getMusicXmlChild(note, "pitch");
        let part = note.parentElement;
        while (part && part.localName !== "part") part = part.parentElement;
        if (!pitch || !part) return null;

        const step = getMusicXmlChild(pitch, "step")?.textContent.trim();
        const alter = Number(getMusicXmlChild(pitch, "alter")?.textContent || 0);
        const octave = getMusicXmlChild(pitch, "octave")?.textContent.trim();
        if (!step || !Number.isFinite(alter) || !octave) return null;

        const voice = getMusicXmlChild(note, "voice")?.textContent.trim() || "1";
        const staff = getMusicXmlChild(note, "staff")?.textContent.trim() || "1";
        return {
            key: JSON.stringify([part.getAttribute("id"), voice, staff, step, alter, octave]),
            starts: ties.some(tie => tie.getAttribute("type") === "start"),
            stops: ties.some(tie => tie.getAttribute("type") === "stop")
        };
    }

    function mergeTiedPlaybackNotes(timeline) {
        const activeTies = new Map();
        let previousMeasureIndex = null;

        for (const event of timeline) {
            if (previousMeasureIndex !== null &&
                event.measureIndex !== previousMeasureIndex &&
                event.measureIndex !== previousMeasureIndex + 1) {
                activeTies.clear();
            }
            previousMeasureIndex = event.measureIndex;

            for (const note of event.notes) {
                if (!note.tieKey) continue;

                const tiedNote = note.tieStops ? activeTies.get(note.tieKey) : null;
                if (tiedNote) {
                    tiedNote.duration += note.duration;
                    note.isTieContinuation = true;
                    if (!note.tieStarts) activeTies.delete(note.tieKey);
                } else if (note.tieStarts) {
                    activeTies.set(note.tieKey, note);
                }
            }

            event.notes = event.notes.filter(note => !note.isTieContinuation);
        }

        return timeline;
    }

    function getTransposeSemitones(transpose) {
        const chromatic = Number(getMusicXmlChild(transpose, "chromatic")?.textContent || 0);
        const octaveChange = Number(
            getMusicXmlChild(transpose, "octave-change")?.textContent || 0
        );
        if (!Number.isFinite(chromatic) || !Number.isInteger(octaveChange)) {
            throw new Error("La transposition MusicXML d’un instrument est invalide.");
        }
        return chromatic + octaveChange * 12;
    }

    function buildPlaybackTranspositions(xmlDocument) {
        const transpositions = new WeakMap();

        function processMeasureContent(measure, state) {
            for (const child of Array.from(measure.children)) {
                if (child.localName === "attributes") {
                    for (const transpose of getMusicXmlChildren(child, "transpose")) {
                        const staffNumber = transpose.getAttribute("number");
                        const semitones = getTransposeSemitones(transpose);
                        if (staffNumber) {
                            state.staves.set(staffNumber, semitones);
                        } else {
                            state.global = semitones;
                            state.staves.clear();
                        }
                    }
                } else if (child.localName === "note") {
                    const staffNumber = getMusicXmlChild(child, "staff")?.textContent.trim() || "1";
                    const semitones = state.staves.has(staffNumber)
                        ? state.staves.get(staffNumber)
                        : state.global;
                    transpositions.set(child, semitones);
                }
            }
        }

        if (xmlDocument?.documentElement?.localName === "score-timewise") {
            const statesByPart = new Map();
            for (const measure of getMusicXmlChildren(xmlDocument.documentElement, "measure")) {
                for (const part of getMusicXmlChildren(measure, "part")) {
                    const partId = part.getAttribute("id");
                    let state = statesByPart.get(partId);
                    if (!state) {
                        state = { global: 0, staves: new Map() };
                        statesByPart.set(partId, state);
                    }
                    processMeasureContent(part, state);
                }
            }
        } else {
            for (const part of getMusicXmlChildren(xmlDocument?.documentElement, "part")) {
                const state = { global: 0, staves: new Map() };
                for (const measure of getMusicXmlChildren(part, "measure")) {
                    processMeasureContent(measure, state);
                }
            }
        }

        return transpositions;
    }

    function getMusicXmlPlaybackMeasures(xmlDocument) {
        const root = xmlDocument?.documentElement;
        if (root?.localName === "score-timewise") {
            return getMusicXmlChildren(root, "measure").map(measure =>
                getMusicXmlChildren(measure, "part")
            );
        }

        const parts = getMusicXmlChildren(root, "part");
        const measureLists = parts.map(part => getMusicXmlChildren(part, "measure"));
        const measureCount = Math.max(0, ...measureLists.map(measures => measures.length));
        return Array.from({ length: measureCount }, (_, index) =>
            measureLists.map(measures => measures[index]).filter(Boolean)
        );
    }

    function getMusicXmlPlaybackNavigation(xmlDocument) {
        const measures = getMusicXmlPlaybackMeasures(xmlDocument);
        const navigation = measures.map(() => ({
            repeats: [],
            endings: [],
            segnos: [],
            codas: [],
            jumps: [],
            fine: false
        }));

        measures.forEach((parts, index) => {
            const markerKeys = new Set();
            for (const part of parts) {
                const measure = xmlDocument.documentElement.localName === "score-timewise"
                    ? part
                    : part;
                for (const barline of getMusicXmlChildren(measure, "barline")) {
                    const location = barline.getAttribute("location") || "right";
                    for (const repeat of getMusicXmlChildren(barline, "repeat")) {
                        const direction = repeat.getAttribute("direction");
                        if (direction !== "forward" && direction !== "backward") continue;
                        const key = `repeat:${direction}:${location}:${repeat.getAttribute("times") || ""}`;
                        if (markerKeys.has(key)) continue;
                        markerKeys.add(key);
                        navigation[index].repeats.push({
                            direction,
                            location,
                            times: Number(repeat.getAttribute("times")) || 2
                        });
                    }

                    for (const ending of getMusicXmlChildren(barline, "ending")) {
                        const type = ending.getAttribute("type");
                        if (!["start", "stop", "discontinue"].includes(type)) continue;
                        const number = ending.getAttribute("number") || "";
                        const key = `ending:${type}:${location}:${number}`;
                        if (markerKeys.has(key)) continue;
                        markerKeys.add(key);
                        navigation[index].endings.push({ type, location, number });
                    }
                }

                for (const direction of getMusicXmlChildren(measure, "direction")) {
                    for (const sound of getMusicXmlChildren(direction, "sound")) {
                        const segno = sound.getAttribute("segno");
                        const coda = sound.getAttribute("coda");
                        if (segno && !navigation[index].segnos.includes(segno)) {
                            navigation[index].segnos.push(segno);
                        }
                        if (coda && !navigation[index].codas.includes(coda)) {
                            navigation[index].codas.push(coda);
                        }

                        const dacapo = sound.getAttribute("dacapo");
                        const dalsegno = sound.getAttribute("dalsegno");
                        const tocoda = sound.getAttribute("tocoda");
                        const fine = sound.getAttribute("fine");
                        if ((dacapo && dacapo !== "no") ||
                            (dalsegno && dalsegno !== "no") ||
                            (tocoda && tocoda !== "no") ||
                            (fine && fine !== "no")) {
                            const key = [dacapo, dalsegno, tocoda, fine].join("|");
                            if (!markerKeys.has(`sound:${key}`)) {
                                markerKeys.add(`sound:${key}`);
                                navigation[index].jumps.push({
                                    dacapo: dacapo && dacapo !== "no",
                                    dalsegno: dalsegno && dalsegno !== "no"
                                        ? dalsegno
                                        : null,
                                    tocoda: tocoda && tocoda !== "no" ? tocoda : null,
                                    fine: fine && fine !== "no"
                                });
                            }
                        }
                    }
                }
            }

            navigation[index].fine = navigation[index].jumps.some(jump => jump.fine);
        });

        return navigation;
    }

    function getPlaybackRepeatPairs(navigation) {
        const openRepeats = [];
        const pairs = [];

        navigation.forEach((measure, index) => {
            for (const repeat of measure.repeats) {
                if (repeat.direction === "forward") {
                    openRepeats.push({
                        start: repeat.location === "left" ? index : index + 1
                    });
                    continue;
                }

                const end = repeat.location === "left" ? index - 1 : index;
                const open = openRepeats.pop();
                const start = open?.start ?? 0;
                if (start <= end && end < navigation.length) {
                    pairs.push({ start, end, times: repeat.times });
                }
            }
        });

        return pairs;
    }

    function getPlaybackEndingRanges(navigation) {
        const openEndings = [];
        const ranges = [];

        navigation.forEach((measure, index) => {
            for (const ending of measure.endings) {
                const markerIndex = ending.type === "start"
                    ? ending.location === "left" ? index : index + 1
                    : ending.location === "left" ? index - 1 : index;
                if (ending.type === "start") {
                    openEndings.push({
                        start: markerIndex,
                        numbers: ending.number
                    });
                } else {
                    const openIndex = openEndings.findIndex(open =>
                        !ending.number || !open.numbers || open.numbers === ending.number
                    );
                    if (openIndex >= 0) {
                        const open = openEndings.splice(openIndex, 1)[0];
                        ranges.push({
                            start: open.start,
                            end: markerIndex,
                            numbers: open.numbers
                        });
                    }
                }
            }
        });

        for (const open of openEndings) {
            ranges.push({
                start: open.start,
                end: navigation.length - 1,
                numbers: open.numbers
            });
        }

        return ranges;
    }

    function parseEndingNumbers(value) {
        const numbers = new Set();
        for (const token of value.split(/[,\s]+/).filter(Boolean)) {
            const range = token.match(/^(\d+)-(\d+)$/);
            if (range) {
                const start = Number(range[1]);
                const end = Number(range[2]);
                for (let number = start; number <= end; number++) numbers.add(number);
            } else if (/^\d+$/.test(token)) {
                numbers.add(Number(token));
            }
        }
        return numbers;
    }

    function getEndingPass(range, repeatPairs, repeatCounts) {
        const containing = repeatPairs
            .filter(pair => pair.start <= range.start && pair.end >= range.start)
            .sort((left, right) => right.start - left.start)[0];
        const adjacentPrevious = repeatPairs
            .filter(pair => pair.end === range.start - 1)
            .sort((left, right) => right.start - left.start)[0];
        const pair = containing || adjacentPrevious;
        return pair ? repeatCounts.get(pair) || 1 : 1;
    }

    function buildPlaybackMeasureRoute(navigation) {
        const repeatPairs = getPlaybackRepeatPairs(navigation);
        const endingRanges = getPlaybackEndingRanges(navigation);
        const endingRangesByStart = new Map();
        for (const range of endingRanges) {
            const ranges = endingRangesByStart.get(range.start) || [];
            ranges.push(range);
            endingRangesByStart.set(range.start, ranges);
        }

        const segnos = new Map();
        const codas = new Map();
        navigation.forEach((measure, index) => {
            for (const label of measure.segnos) {
                if (!segnos.has(label)) segnos.set(label, index);
            }
            for (const label of measure.codas) {
                if (!codas.has(label)) codas.set(label, index);
            }
        });

        const repeatCounts = new Map();
        const route = [];
        let measureIndex = 0;
        let jumpTaken = false;
        let codaArmed = false;
        let codaTaken = false;
        let safety = 0;

        while (measureIndex < navigation.length && safety < 10000) {
            safety++;
            const ranges = endingRangesByStart.get(measureIndex) || [];
            const skippedEnding = ranges.find(range => {
                const allowedPasses = parseEndingNumbers(range.numbers);
                return allowedPasses.size > 0 &&
                    !allowedPasses.has(getEndingPass(range, repeatPairs, repeatCounts));
            });
            if (skippedEnding) {
                measureIndex = skippedEnding.end + 1;
                continue;
            }

            route.push(measureIndex);
            if (navigation[measureIndex].fine && jumpTaken) break;

            const repeat = repeatPairs.find(pair => pair.end === measureIndex);
            if (repeat) {
                const pass = repeatCounts.get(repeat) || 1;
                if (pass < repeat.times) {
                    repeatCounts.set(repeat, pass + 1);
                    for (const nestedRepeat of repeatPairs) {
                        if (nestedRepeat !== repeat &&
                            nestedRepeat.start >= repeat.start &&
                            nestedRepeat.end <= repeat.end) {
                            repeatCounts.delete(nestedRepeat);
                        }
                    }
                    measureIndex = repeat.start;
                    continue;
                }
            }

            const jumps = navigation[measureIndex].jumps;
            if (!jumpTaken) {
                const jump = jumps.find(item => item.dacapo || item.dalsegno);
                if (jump) {
                    if (jump.dacapo) {
                        measureIndex = 0;
                    } else {
                        const target = segnos.get(jump.dalsegno) ??
                            (segnos.size === 1 ? segnos.values().next().value : undefined);
                        if (target === undefined) {
                            throw new Error(`Le renvoi D.S. « ${jump.dalsegno} » ne correspond à aucun segno.`);
                        }
                        measureIndex = target;
                    }
                    jumpTaken = true;
                    codaArmed = true;
                    continue;
                }
            }

            if (jumpTaken && codaArmed && !codaTaken) {
                const toCoda = jumps.find(item => item.tocoda);
                if (toCoda) {
                    const target = codas.get(toCoda.tocoda) ??
                        (codas.size === 1 ? codas.values().next().value : undefined);
                    if (target === undefined) {
                        throw new Error(`Le renvoi « To Coda » « ${toCoda.tocoda} » ne correspond à aucun coda.`);
                    }
                    measureIndex = target;
                    codaTaken = true;
                    continue;
                }
            }

            measureIndex++;
        }

        if (safety >= 10000) {
            throw new Error("La partition contient trop de reprises ou de renvois.");
        }

        return route;
    }

    function expandPlaybackTimeline(timeline, route, measureCount) {
        const eventsByMeasure = new Map();
        for (const event of timeline) {
            const events = eventsByMeasure.get(event.measureIndex) || [];
            events.push(event);
            eventsByMeasure.set(event.measureIndex, events);
        }

        const measureStarts = Array(measureCount).fill(null);
        for (let index = 0; index < measureCount; index++) {
            const events = eventsByMeasure.get(index);
            if (events?.length) measureStarts[index] = events[0].time;
        }

        const measureDurations = Array(measureCount).fill(0);
        for (let index = 0; index < measureCount; index++) {
            const start = measureStarts[index];
            if (start === null) continue;

            const nextStart = measureStarts.slice(index + 1).find(value => value !== null);
            if (nextStart !== undefined) {
                measureDurations[index] = nextStart - start;
                continue;
            }

            const events = eventsByMeasure.get(index) || [];
            const end = Math.max(
                start,
                ...events.map(event => event.time + Math.max(
                    0,
                    ...event.notes.map(note => note.duration)
                ))
            );
            measureDurations[index] = end - start;
        }

        const expanded = [];
        let playbackTime = 0;
        for (const measureIndex of route) {
            const events = eventsByMeasure.get(measureIndex) || [];
            const measureStart = measureStarts[measureIndex];
            if (measureStart === null) {
                playbackTime += measureDurations[measureIndex];
                continue;
            }

            for (const event of events) {
                expanded.push({
                    ...event,
                    time: playbackTime + event.time - measureStart,
                    notes: event.notes.map(note => ({ ...note }))
                });
            }
            playbackTime += measureDurations[measureIndex];
        }

        return expanded;
    }

    function buildPlaybackTimeline() {
        const iterator = osmd.cursor.Iterator.clone();
        const xmlDocument = window.PartitionClick.getMusicXmlDocument();
        const transpositions = buildPlaybackTranspositions(xmlDocument);
        const timeline = [];
        let safety = 0;

        while (!iterator.EndReached && safety < 100000) {
            const timestamp = iterator.currentTimeStamp?.realValue ??
                iterator.currentTimeStamp?.RealValue ?? 0;
            const time = timestamp * 4;
            const measureIndex = iterator.CurrentMeasureIndex;
            const measure = measureIndex + 1;
            const relativeTimestamp = iterator.CurrentRelativeInMeasureTimestamp?.RealValue ??
                iterator.CurrentRelativeInMeasureTimestamp?.realValue ?? 0;
            const timeInMeasure = relativeTimestamp * 4;
            const notes = [];

            for (const voice of iterator.CurrentVoiceEntries) {
                for (const note of voice.Notes) {
                    if (!note || note.isRest()) continue;
                    const sourceNote = getMusicXmlNoteSource(note);
                    const transposition = sourceNote && transpositions.has(sourceNote)
                        ? transpositions.get(sourceNote)
                        : 0;
                    const tieDetails = sourceNote
                        ? getMusicXmlTieDetails(sourceNote)
                        : null;
                    const midi = note.halfTone + 12 + transposition;
                    const duration = note.Length.RealValue * 4;
                    if (Number.isFinite(midi) && Number.isFinite(duration) && duration > 0) {
                        notes.push({
                            midi,
                            duration,
                            partId: sourceNote ? getMusicXmlPartId(sourceNote) : null,
                            tieKey: tieDetails?.key,
                            tieStarts: tieDetails?.starts,
                            tieStops: tieDetails?.stops
                        });
                    }
                }
            }

            const previous = timeline[timeline.length - 1];
            if (previous && previous.measureIndex === measureIndex &&
                Math.abs(previous.time - time) < 0.00001) {
                previous.notes.push(...notes);
            } else {
                timeline.push({ time, measure, measureIndex, timeInMeasure, notes });
            }

            iterator.moveToNext();
            safety++;
        }

        if (safety >= 100000 && !iterator.EndReached) {
            throw new Error("La partition contient trop de positions à lire.");
        }

        const navigation = getMusicXmlPlaybackNavigation(xmlDocument);
        const route = buildPlaybackMeasureRoute(navigation);
        return mergeTiedPlaybackNotes(
            expandPlaybackTimeline(timeline, route, navigation.length)
        );
    }

    function ensureAudioContext() {
        if (!audioContext) {
            const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextConstructor) {
                throw new Error("Ce navigateur ne prend pas en charge la lecture audio.");
            }
            audioContext = new AudioContextConstructor();
            masterGain = audioContext.createGain();
            masterGain.gain.value = 0.18;
            masterGain.connect(audioContext.destination);
        }

        return audioContext.resume();
    }

    function getInstrumentGain(partId) {
        if (!partId) return masterGain;
        let gain = instrumentGainNodes.get(partId);
        if (!gain) {
            gain = audioContext.createGain();
            gain.gain.value = instrumentVolumes.get(partId) ?? 1;
            gain.connect(masterGain);
            instrumentGainNodes.set(partId, gain);
        }
        return gain;
    }

    function registerAudioNode(oscillator, gain, startTime) {
        const note = { oscillator, gain, startTime, stopScheduled: false };
        activeNotes.add(note);
        oscillator.addEventListener("ended", () => activeNotes.delete(note), { once: true });
        return note;
    }

    function scheduleNote(note, startTime) {
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        const duration = Math.max(0.06, note.duration * 60 / tempo);
        const attackEnd = startTime + Math.min(0.02, duration / 3);
        const noteEnd = startTime + duration;

        oscillator.type = "triangle";
        oscillator.frequency.value = 440 * Math.pow(2, (note.midi - 69) / 12);
        gain.gain.setValueAtTime(0.0001, startTime);
        gain.gain.exponentialRampToValueAtTime(0.16, attackEnd);
        gain.gain.setTargetAtTime(0.0001, noteEnd, 0.05);
        oscillator.connect(gain);
        gain.connect(getInstrumentGain(note.partId));
        registerAudioNode(oscillator, gain, startTime);
        oscillator.start(startTime);
        oscillator.stop(noteEnd + 0.2);
    }

    function scheduleMetronomeClick(startTime, beatIndex) {
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        const frequency = beatIndex % 4 === 0 ? 1320 : 880;

        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, startTime);
        gain.gain.exponentialRampToValueAtTime(0.08, startTime + 0.005);
        gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.04);
        oscillator.connect(gain);
        gain.connect(masterGain);
        registerAudioNode(oscillator, gain, startTime);
        oscillator.start(startTime);
        oscillator.stop(startTime + 0.05);
    }

    function silenceActiveNotes() {
        if (!audioContext) return;
        const now = audioContext.currentTime;

        activeNotes.forEach(note => {
            if (note.stopScheduled) return;
            note.gain.gain.cancelScheduledValues(now);
            note.gain.gain.setTargetAtTime(0.0001, now, 0.015);
            note.oscillator.stop(Math.max(now + 0.04, note.startTime + 0.04));
            note.stopScheduled = true;
        });
    }

    function updateCursorAtBeat(beat) {
        while (cursorEventIndex < playbackEvents.length &&
            playbackEvents[cursorEventIndex].time <= beat) {
            if (cursorEventIndex > 0) {
                const event = playbackEvents[cursorEventIndex];
                const previousEvent = playbackEvents[cursorEventIndex - 1];
                const repeatedWithinMeasure =
                    event.measureIndex === previousEvent.measureIndex &&
                    event.timeInMeasure <= previousEvent.timeInMeasure;
                if (repeatedWithinMeasure ||
                    (event.measureIndex !== previousEvent.measureIndex &&
                        event.measureIndex !== previousEvent.measureIndex + 1)) {
                    osmd.cursor.reset();
                    const iterator = osmd.cursor.Iterator;
                    let safety = 0;
                    while (!iterator.EndReached && safety < 100000) {
                        const measureIndex = iterator.CurrentMeasureIndex;
                        const timeInMeasure =
                            iterator.CurrentRelativeInMeasureTimestamp?.RealValue ??
                            iterator.CurrentRelativeInMeasureTimestamp?.realValue ?? 0;
                        if (measureIndex === event.measureIndex &&
                            timeInMeasure * 4 >= event.timeInMeasure - 0.00001) {
                            break;
                        }
                        if (measureIndex > event.measureIndex) break;
                        osmd.cursor.next();
                        safety++;
                    }
                } else {
                    osmd.cursor.next();
                }
            }
            cursorEventIndex++;
        }
    }

    function updateCursorVisibility() {
        if (!hasRenderedScore) return;

        if (isActive) {
            osmd.cursor.show();
            if (!isPlaying) osmd.cursor.reset();
        } else {
            osmd.cursor.hide();
        }
    }

    function alignPlaybackToBeat(beat, includeCurrentEvent = false) {
        osmd.cursor.reset();
        cursorEventIndex = 0;
        updateCursorAtBeat(beat);
        nextSoundEventIndex = playbackEvents.findIndex(event =>
            includeCurrentEvent
                ? event.time >= beat - 0.00001
                : event.time > beat + 0.01
        );
        if (nextSoundEventIndex < 0) nextSoundEventIndex = playbackEvents.length;
        nextMetronomeBeat = Math.ceil(beat);
    }

    function seekToPartitionClick(event) {
        if (!isActive || !hasRenderedScore || !playbackEvents.length) return;

        const click = event.detail;
        const measureIndex = Number.isInteger(click.measureIndex)
            ? click.measureIndex
            : Number(click.measure) - 1;
        const clickTime = Number(click.timeInMeasure?.quarterBeats) || 0;
        const measureEvents = playbackEvents.filter(entry => entry.measureIndex === measureIndex);
        if (!measureEvents.length) return;

        const targetEvent = measureEvents.reduce((previous, entry) =>
            entry.timeInMeasure <= clickTime + 0.00001 ? entry : previous,
        measureEvents[0]);
        const targetBeat = targetEvent.time;
        const wasPlaying = isPlaying;
        if (wasPlaying) silenceActiveNotes();

        pausedAtBeat = targetBeat;
        playFromCurrentEvent = true;
        alignPlaybackToBeat(targetBeat, true);

        if (wasPlaying) {
            playbackStartTime = audioContext.currentTime + 0.05 - targetBeat * 60 / tempo;
            updatePlayback();
        }

        postPlaybackState();
    }

    function updatePlayback() {
        if (!isPlaying || !audioContext) return;
        const elapsed = currentBeat();
        const lookAheadBeats = lookAheadSeconds * tempo / 60;

        while (nextSoundEventIndex < playbackEvents.length &&
            playbackEvents[nextSoundEventIndex].time <= elapsed + lookAheadBeats) {
            const event = playbackEvents[nextSoundEventIndex];
            const eventAudioTime = Math.max(
                audioContext.currentTime + 0.005,
                playbackStartTime + event.time * 60 / tempo
            );
            event.notes.forEach(note => scheduleNote(note, eventAudioTime));
            nextSoundEventIndex++;
        }

        if (metronomeEnabled) {
            while (nextMetronomeBeat <= elapsed + lookAheadBeats) {
                const clickTime = Math.max(
                    audioContext.currentTime + 0.005,
                    playbackStartTime + nextMetronomeBeat * 60 / tempo
                );
                scheduleMetronomeClick(clickTime, nextMetronomeBeat);
                nextMetronomeBeat++;
            }
        } else {
            nextMetronomeBeat = Math.ceil(elapsed);
        }

        updateCursorAtBeat(elapsed);

        if (elapsed >= durationBeats) {
            stopPlayback();
            return;
        }

        const now = Date.now();
        if (now - lastStateUpdate >= 250) {
            lastStateUpdate = now;
            postPlaybackState();
        }
    }

    async function startPlayback() {
        if (!hasRenderedScore || !playbackEvents.length) return;
        await ensureAudioContext();

        if (pausedAtBeat === 0 && !playFromCurrentEvent) {
            osmd.cursor.reset();
            cursorEventIndex = 0;
            nextSoundEventIndex = 0;
            nextMetronomeBeat = 0;
        } else {
            alignPlaybackToBeat(pausedAtBeat, playFromCurrentEvent);
        }
        playFromCurrentEvent = false;

        playbackStartTime = audioContext.currentTime + 0.05 - pausedAtBeat * 60 / tempo;
        isPlaying = true;
        lastStateUpdate = 0;
        updateCursorVisibility();
        updatePlayback();
        scheduler = window.setInterval(updatePlayback, schedulerInterval);
        postPlaybackState();
    }

    function pausePlayback() {
        if (!isPlaying) return;
        pausedAtBeat = Math.min(durationBeats, currentBeat());
        playFromCurrentEvent = false;
        isPlaying = false;
        window.clearInterval(scheduler);
        scheduler = null;
        silenceActiveNotes();
        if (isActive) updateCursorAtBeat(pausedAtBeat);
        postPlaybackState();
    }

    function stopPlayback() {
        isPlaying = false;
        pausedAtBeat = 0;
        playFromCurrentEvent = false;
        window.clearInterval(scheduler);
        scheduler = null;
        silenceActiveNotes();
        if (hasRenderedScore) osmd.cursor.reset();
        cursorEventIndex = 0;
        nextSoundEventIndex = 0;
        nextMetronomeBeat = 0;
        postPlaybackState();
    }

    function togglePlayback() {
        if (isPlaying) {
            pausePlayback();
            return;
        }
        startPlayback().catch(formatPlaybackError);
    }

    function handlePlaybackControl(event, message) {
        switch (message.action) {
            case "toggle":
                togglePlayback();
                break;
            case "stop":
            case "rewind":
                stopPlayback();
                break;
            case "toggle-follow":
                followEnabled = !followEnabled;
                if (hasRenderedScore) osmd.cursor.CursorOptions.follow = followEnabled;
                postPlaybackState();
                break;
            case "toggle-metronome":
                metronomeEnabled = !metronomeEnabled;
                nextMetronomeBeat = Math.ceil(currentBeat());
                postPlaybackState();
                break;
            case "toggle-time-display":
                showMeasureBeat = !showMeasureBeat;
                postPlaybackState();
                break;
            default:
                console.error("Unknown score playback action:", message.action);
        }
    }

    function handleMenuSelection(event) {
        isActive = event.detail.activity === "play";
        updateCursorVisibility();
    }

    function handlePlaybackControlsReady() {
        postPlaybackState();
    }

    function initialize(scoreDisplay, toolbarWindow, mixerWindow) {
        if (isInitialized) return;
        isInitialized = true;
        osmd = scoreDisplay;
        // Playback builds its own route, so keep the OSMD iterator linear.
        osmd.EngravingRules.CursorIgnoreRepetitions = true;
        horizontalMenuWindow = toolbarWindow;
        playScreenFrame = mixerWindow
            ? null
            : window.parent.document.getElementById("play-screen-frame");
        playScreenWindow = mixerWindow || playScreenFrame?.contentWindow || null;
        playScreenFrame?.addEventListener("load", sendMixerState);
        isActive = window.MenuActions.getSelectedMenu() === "play";
        window.addEventListener("viritura:vertical-menu-change", handleMenuSelection);
        window.addEventListener("viritura:partition-click", seekToPartitionClick);

        window.ButtonActionList.addMessages(window, "viritura-index-new", [
            {
                message: "playback-control",
                source: horizontalMenuWindow,
                types: { action: "string" },
                handler: "handlePlaybackControl"
            },
            {
                message: "playback-controls-ready",
                source: horizontalMenuWindow,
                handler: "handlePlaybackControlsReady"
            }
        ], {
            handlePlaybackControl,
            handlePlaybackControlsReady
        });
        window.ButtonActionList.addMessages(window, "viritura-play-mixer", [
            {
                message: "instrument-volume-change",
                source: playScreenWindow,
                types: { partId: "string", volume: "number" },
                handler: "handleInstrumentVolumeChange"
            }
        ], {
            handleInstrumentVolumeChange
        });
        if (mixerWindow) sendMixerState();
        postPlaybackState();
    }

    function onScoreLoading() {
        isPlaying = false;
        pausedAtBeat = 0;
        playFromCurrentEvent = false;
        hasRenderedScore = false;
        playbackEvents = [];
        durationBeats = 0;
        window.clearInterval(scheduler);
        scheduler = null;
        silenceActiveNotes();
        postPlaybackState();
    }

    function onScoreRendered() {
        playbackEvents = buildPlaybackTimeline();
        durationBeats = playbackEvents.reduce((duration, event) => {
            const eventEnd = event.time + Math.max(
                0,
                ...event.notes.map(note => note.duration)
            );
            return Math.max(duration, eventEnd);
        }, 0);
        hasRenderedScore = true;
        osmd.cursor.CursorOptions.follow = followEnabled;
        sendMixerState();
        updateCursorVisibility();
        postPlaybackState();
    }

    window.PlayActions = Object.freeze({
        initialize,
        onScoreLoading,
        onScoreRendered,
        stop: stopPlayback
    });
})();
