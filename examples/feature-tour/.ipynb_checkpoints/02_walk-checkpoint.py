"""Forward one second, stop, backward one second, stop, shake."""
from tour_support import launch


def program(dog):
    dog.stand()
    print("Forward for 1 second")
    dog.walk_forward(seconds=1)  # Stops automatically.
    dog.wait(1)
    print("Backward for 1 second")
    dog.walk_backward(seconds=1)  # Stops automatically.
    dog.wait(1)
    dog.shake()
    dog.wait(5)


if __name__ == "__main__":
    launch(program, __doc__, required=('stand', 'walk_forward', 'walk_backward', 'shake'), sim_only=False, world=None)
