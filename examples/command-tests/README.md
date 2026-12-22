# Go2 command checks

Open Program → choose one file → Test (no movement). Preview only shows steps. Real runs require an updated app, clear space, an adult operator with the physical remote and the readiness check. End one run before starting another. A lost link can block Stop. Never run the backflip file on the robot.

All real results are pending. Record pass, fail or unavailable for each device. A request in the log does not prove physical motion. The source below shows what the simulator exports. Pocket adaptations are described beside each test.

## 01-Sensors-and-close
Read the connection, position and speed. The camera snapshot gives way to a LiDAR view after three seconds. Close ends the file before Shake and keeps Pocket connected. Missing sensors may end this test early.

```python
dog.capabilities()
print(dog.pose())
print(dog.velocity())
dog.camera()
dog.wait(3)
dog.lidar()
dog.close()
dog.shake()
```

## 02-Poses-and-stop
Check the starting pose, stand, shake once, sit and lie down. Pocket may stand between poses. The second shake must never happen.

```python
dog.reset()
dog.stand()
dog.wait(2)
dog.shake()
dog.wait(4)
dog.sit()
dog.wait(3)
dog.laydown()
dog.wait(3)
dog.stop()
dog.shake()
```

## 03-Voice-and-visitors
Try SIT, situation and silence. Only the first two trigger the voice sit. The following person check always sits, watches for one second and logs true or false. Stand again, then sit and wait up to 20 seconds for a visitor. Expect one immediate greeting on detection. Also try an empty room.

```python
dog.stand()
words = dog.wait_for_words(seconds=3)
if "sit" in words.lower():
    dog.sit()
    dog.wait(3)
dog.stand()
print(dog.person_visible())
dog.stand()
def greet():
    dog.shake()
    dog.wait(4)
dog.on_person_seen(greet)
```

## 04-Record-and-play
Record three seconds with permission. Replay saves the recording in the robot library. Stop playback, play dog_song.mp3 for two seconds, then stop audio. The second clip must exist in the library. Change the clip field to match your file if needed.

```python
dog.listen(3)
dog.say_again()
dog.wait(4)
dog.hush()
dog.say("dog_song.mp3")
dog.wait(2)
dog.hush()
```

## 05-Move-and-reset
Move forward, turn left, then step left. Pocket requests a stop after each 0.6 second segment. Reset checks position and heading. Expect a manual return message when away from the start. It never drives back automatically.

```python
dog.forward(0.3)
dog.wait(0.6)
dog.turn(0.5)
dog.wait(0.6)
dog.move(vy=0.25)
dog.wait(0.6)
dog.reset()
```

## 06-Timed-walk-and-cancel
Full joystick input. Clear space in both directions. Walk forward for 0.4 seconds, pause for two seconds and walk backward for 0.4 seconds. Cancel prevents the shake. Equal times do not guarantee a return to the start.

```python
dog.walk_forward(0.4)
dog.wait(2)
dog.walk_backward(0.4)
dog.stop_code()
dog.shake()
```

## 07-PREVIEW-ONLY-Backflip
Preview only. Run on Dog stays disabled even after checking both boxes.

```python
dog.backflip()
```
