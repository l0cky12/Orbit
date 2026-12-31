import unittest

from computer_use import overlay


class OverlayTest(unittest.TestCase):
    def test_only_a_plain_color_code_is_accepted(self):
        self.assertEqual(overlay.parse_color("#FF3B30").lower(), "#ff3b30")
        for value in (None, "", "red", "#fff", "#12345g", "#ff3b30; x", 7, ["#ff3b30"]):
            self.assertEqual(overlay.parse_color(value), overlay.DEFAULT_COLOR)

    def test_border_is_solid_at_the_edge_and_leaves_the_middle_clear(self):
        for size in ((1280, 800), (3840, 2160), (800, 1280)):
            image = overlay.border(size, "#ff3b30")
            width, height = size
            self.assertEqual(image.size, size)
            for point in ((0, height // 2), (width - 1, height // 2), (width // 2, 0), (width // 2, height - 1)):
                self.assertEqual(image.getpixel(point), (255, 59, 48, 255))
            reach = overlay.border_reach(size)
            fade = [image.getpixel((x, height // 2))[3] for x in range(reach + 1)]
            self.assertEqual(fade, sorted(fade, reverse=True))
            self.assertEqual(fade[-1], 0)
            self.assertEqual(image.getpixel((width // 2, height // 2))[3], 0)

    def test_marks_stay_visible_on_very_light_colors(self):
        self.assertNotEqual(overlay.ink("#ffffff"), overlay.ink("#8a42ff"))

    def test_buttons_fit_in_the_pill_and_long_names_are_cut_before_them(self):
        for names in (("Stop",), ("Pause", "Resume", "Stop")):
            boxes = overlay.button_boxes(names)
            edges = [edge for name in names for edge in (boxes[name][0], boxes[name][2])]
            self.assertEqual(edges, sorted(edges))
            self.assertLess(edges[-1], overlay.PILL[0])
        left = overlay.button_boxes(("Stop",))["Stop"][0]
        long, blank = (overlay.pill(text, "#8a42ff", ("Stop",)) for text in ("A very long application name " * 5, ""))
        stop = (left, 0, *overlay.PILL)
        self.assertEqual(long.crop(stop).tobytes(), blank.crop(stop).tobytes())
        self.assertNotEqual(long.tobytes(), blank.tobytes())

    def test_stop_can_name_its_key_in_a_wider_pill(self):
        box = overlay.button_boxes(("Pause", "Resume", "Stop"), "Esc")
        self.assertLess(box["Resume"][2], box["Stop"][0])
        self.assertEqual(box["Stop"][2], overlay.pill_size("Esc")[0] - 5)
        self.assertGreater(box["Stop"][2] - box["Stop"][0], 28)
        for ended in ((), ("Stop",)):
            self.assertEqual(overlay.pill("Done", "#8a42ff", ended, key="Esc").size, overlay.pill_size("Esc"))

    def test_pointer_path_ends_exactly_on_the_target(self):
        for end in ((900, 40), (10, 10), (11, 10)):
            self.assertEqual(tuple(overlay.path((10, 10), end, 1)), end)

    def test_caption_names_the_app_and_never_the_typed_text(self):
        typing = dict(kind="type", text="my password")
        self.assertEqual(overlay.caption(typing, "Notes.txt - Notepad"), "Typing in Notepad")
        self.assertEqual(overlay.caption(dict(kind="focus", title="Inbox - Mail"), "Inbox - Mail"), "Opening Mail")
        self.assertEqual(overlay.caption(typing, ""), "Working")

    def test_step_names_the_window_and_never_the_typed_text(self):
        typing = dict(kind="type", text="my password")
        self.assertEqual(overlay.step(typing, "Inbox - Firefox"), "Typing in Inbox - Firefox")
        self.assertEqual(overlay.step(dict(kind="click", x=0.5, y=0.5), "Inbox - Firefox"), "Clicking in Inbox - Firefox")
        self.assertEqual(overlay.step(typing, ""), "Working")


if __name__ == "__main__":
    unittest.main()
