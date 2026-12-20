# Timed voice commands

In the Go2 Actions list, **Timed voice commands** opens a separate panel.
Choose 1–60 seconds (default **3**) and press **Record**. Speak near the dog’s
microphone. It records the full interval, transcribes, then requests Sit if
the text contains `sit`, ignoring capitalization. `sitting`, `situation` and
`don't sit` all match by design. The existing Voice to text panel keeps its
live exact-utterance behavior.

Recording requires confirmed standing by default. The red standing gate and
Stand button are shared with the original panel. Stop, Cancel, Close,
backgrounding, connection loss or lost standing cancel the capture and any
pending action. No partial transcript triggers a timed action.

Add or change rules in `src/ui/timed-voice-commands.ts`. Each rule has a name,
a `contains` list and a sport command. The first matching rule runs once.
The comments show Shake and Laydown examples, plus optional `set` / `seat`
aliases. The runner keeps the standing check; the matcher never sends robot
commands itself.

## Test.ipynb

The notebook's new **Timed voice → Sit** cell uses:

```python
dog.stand()
seconds = 3
words = dog.wait_for_words(seconds=seconds)
print("Heard:", words)
if "sit" in words.lower():
    dog.sit()
```

Simulation: open **Words for your notebook** in the simulator panel. Run the
cell, then press **Record words**. This uses the laptop microphone. Choose
**Typed practice** and enter a sentence before running the cell to test the
same code without recording audio. No words returns an empty string; a
cancelled/failed recording raises an error so the subsequent action does not
run.

Physical Go2: the existing local mentor-enabled Pocket notebook bridge now
supports `wait_for_words` too. It uses the same timed-recording panel and the
dog's microphone, and returns text to Python without choosing a motion.
The standalone app button uses the rule list; the notebook uses its `if`.

The engines differ by platform: iOS uses the existing native Apple recognizer,
Pocket's web fallback uses its existing Whisper worker, and the simulator uses
the browser's speech recognizer. Browser recognition support varies and may
send audio to an online service; the simulator labels this before recording.
See [SpeechRecognition documentation](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition).
Typed practice stays local. No new recognition package was installed.

Tests use fake recognition/hardware plus real local HTTP transport. Physical
dog microphone recognition and motion still need a supervised device test.
