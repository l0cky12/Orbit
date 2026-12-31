"""Only the local controller can turn a proposed action into input."""

import base64
import io
import json
import time

from PIL import ImageChops


class Stopped(Exception):
    pass


def picture(frame):
    view = frame.copy()
    view.thumbnail((1440, 1000))
    data = io.BytesIO()
    view.save(data, "JPEG", quality=85)
    return {"mediaType": "image/jpeg", "data": base64.b64encode(data.getvalue()).decode()}


def changed(before, after, action):
    if before.size != after.size:
        return True
    diff = ImageChops.difference(before, after).convert("L")
    for x, y in (("x", "y"), ("toX", "toY")):
        if x in action:
            left, top = round(before.width * action[x]), round(before.height * action[y])
            if diff.crop((left - 16, top - 16, left + 16, top + 16)).getextrema()[1] > 32:
                return True
    # Unrelated animation can continue outside a pointer target.
    if "x" in action:
        return False
    # Permit a blinking caret away from keyboard input.
    return sum(diff.histogram()[25:]) > before.width * before.height * 0.002


def run(backend, ui, goal, scope, plan, controls):
    history = []
    previous = None
    repeats = 0
    unsent = 0
    ending = None
    try:
        for _ in range(32):
            try:
                ui.checkpoint()
                frame = backend.capture()
                observation = dict(goal=goal, scope=scope, image=picture(frame),
                                   controls=controls(frame.size), history=history[-12:])
                apps = backend.apps()[:20] if scope == "desktop" and hasattr(backend, "apps") else []
                if apps:
                    observation["apps"] = [title[:160] for _, title in apps]
                if ui.checkpoint():
                    continue
                result = plan(observation)
                action = result["action"]
                if ui.checkpoint():
                    history.append("User took over. Check the new screen before continuing.")
                    continue
                kind = action["kind"]
                if kind == "wait":
                    ui.wait(1)
                    continue
                if kind == "stop":
                    ending = "Stopped"
                    return "Stopped. " + action["message"]
                if kind == "focus":
                    index = action.get("app")
                    if type(index) is not int or not 1 <= index <= len(apps):
                        raise RuntimeError("Select an application from the current desktop.")
                    target = apps[index - 1]
                    action = dict(kind="focus", app=index, title=target[1][:160])
                if action == previous and kind in ("type", "key", "click", "doubleClick", "rightClick", "drag"):
                    ending = "Stopped"
                    return "Stopped before repeating input. Check the application."
                if action == previous and repeats >= 1:
                    ending = "Stopped"
                    return "Stopped after two identical actions. Check the application."
                if kind != "done":
                    ui.approve(action, frame)
                if ui.checkpoint():
                    history.append("User took over. Check the new screen before continuing.")
                    continue
                now = backend.capture()
                # A backend that can name the tab and the focused control does not need still pixels.
                # A page with a video never has them.
                steady = hasattr(backend, "steady") and backend.steady(action)
                if not steady and changed(frame, now, action):
                    history.append("The screen changed. Nothing was sent. Find the target again.")
                    continue
                if hasattr(backend, "verify_action"):
                    backend.verify_action(action)
                if kind == "done":
                    ending = "Done"
                    return "Model report: " + action["message"]
                repeats = repeats + 1 if action == previous else 0
                previous = action
                ui.announce(action)
                if kind == "focus":
                    if target not in backend.apps():
                        history.append("The application changed. Nothing was sent.")
                        continue
                    backend.focus_app(target[0])
                else:
                    backend.perform(action)
                unsent = 0
                history.append(json.dumps(action, ensure_ascii=False)[:500])
                ui.wait(0.35)
                if hasattr(backend, "confirm_input"):
                    confirmation = backend.confirm_input(action)
                    if confirmation:
                        return confirmation
            except RuntimeError as error:
                reason = getattr(error, "reason", None)
                if reason == "stop":
                    raise Stopped(getattr(backend, "stop_reason", "")) from error
                if reason == "unsent" and unsent < 4:
                    # Nothing reached the app, so the same step is not a repeat.
                    previous = None
                    unsent += 1
                    history.append(f"Nothing was sent. {error} Look again.")
                    ui.wait(0.25)
                    continue
                if reason not in ("pause", "stale"):
                    raise
                history.append("Interrupted. Check what actually happened before continuing.")
                # Part of a text may have arrived. Typing it again could double it.
                if previous and previous["kind"] != "type":
                    previous = None
                ui.wait(0.25)
        ending = "Stopped"
        return "Stopped at the 32 step limit. Check the application."
    except Stopped:
        ending = "Stopped"
        raise
    finally:
        # No input follows this point. A failed goodbye must not hide the result.
        try:
            if ending:
                ui.finish(ending)
        except Exception:
            pass
        finally:
            backend.close()


def visible_controls(size):
    """Only inspect the active desktop window. Never read editable text."""
    try:
        import gi
        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi
        Atspi.set_timeout(80, 100)
        deadline = time.monotonic() + 0.15
        desktop = Atspi.get_desktop(0)
        labels = []
        for index in range(min(desktop.get_child_count(), 40)):
            if time.monotonic() >= deadline:
                break
            app = desktop.get_child_at_index(index)
            for i in range(min(app.get_child_count(), 16)):
                window = app.get_child_at_index(i)
                if not window.get_state_set().contains(Atspi.StateType.ACTIVE):
                    continue
                pending = [window]
                while pending and len(labels) < 50 and time.monotonic() < deadline:
                    item = pending.pop()
                    if not item.get_state_set().contains(Atspi.StateType.SHOWING):
                        continue
                    if item.get_role() in (Atspi.Role.PUSH_BUTTON, Atspi.Role.CHECK_BOX,
                                           Atspi.Role.MENU_ITEM, Atspi.Role.PAGE_TAB):
                        box = item.get_extents(Atspi.CoordType.SCREEN)
                        x, y = (box.x + box.width / 2) / size[0], (box.y + box.height / 2) / size[1]
                        if 0 <= x <= 1 and 0 <= y <= 1 and item.get_name():
                            labels.append(f"{round(x*1000)},{round(y*1000)} {item.get_name()[:120]}")
                    pending.extend(item.get_child_at_index(j) for j in range(min(item.get_child_count(), 60)))
                return labels
        return labels
    except Exception:
        return []
