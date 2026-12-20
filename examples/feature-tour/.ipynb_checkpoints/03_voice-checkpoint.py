"""Record words for 3 seconds. Sit, shake, or lay down if those words appear."""
from tour_support import launch


def program(dog):
    dog.stand()
    # On the screen dog, press Record words in the popup, or use Typed practice.
    # Real dog: Pocket records the DOG microphone. Recognition must be available.
    words = dog.wait_for_words(seconds=3, display_seconds=5)
    print("Heard:", words)
    words = words.lower()
    # CHANGE the word and action here. Contains matching is intentional.
    if "sit" in words:
        dog.sit()
    elif "shake" in words:
        dog.shake()
    elif "laydown" in words.replace(" ", ""):
        dog.laydown()
    else:
        print("No matching word. No action.")
    dog.wait(5)


if __name__ == "__main__":
    launch(program, __doc__, required=('stand', 'wait_for_words', 'sit', 'shake', 'laydown'), sim_only=False, world=None)
