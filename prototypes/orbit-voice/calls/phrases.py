"""The caller's questions in replay order."""

QUESTIONS = {
    "pack": "I have a dog named Pepper. What should I pack for a walk?",
    "name": "What was my dog's name?",
    "rain": "What if it starts raining?",
    "dry": "How do I dry her paws when we get back?",
}
TURNS = {"hear": "Can you hear me?", **QUESTIONS}


def turn_names(count):
    names = list(TURNS)
    return [names[i % len(names)] for i in range(count)]
