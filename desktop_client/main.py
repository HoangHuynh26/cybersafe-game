"""Pygame client for the CyberSafe Chibi branching scenarios."""

import asyncio
from functools import lru_cache
import json
from pathlib import Path
import sys
import time
from urllib.parse import parse_qs
from uuid import uuid4

import pygame

from scenario_core import evaluate_path, load_scenarios


ASSETS = Path(__file__).resolve().parent / "assets"
DESKTOP = (1024, 770)
PORTRAIT = (620, 1020)
PAPER = "#fcf8ed"
CARD = "#fffdf8"
INK = "#193b32"
MUTED = "#4f665d"
FOREST = "#143e34"
GREEN = "#287d69"
MINT = "#d8efd3"
LINE = "#d8e1d4"
GOLD = "#f9e9b7"
RUST = "#8b492e"
RISK = "#fae5d9"
DIMENSIONS = {
    "confidentiality": "Tính bí mật",
    "integrity": "Toàn vẹn",
    "availability": "Sẵn sàng",
    "hygiene": "Vệ sinh bảo mật",
}
ACCENTS = ("#f9dfce", "#dceee0", "#e0ebfb", "#ece3f4", "#f7ebc9")


@lru_cache(maxsize=24)
def font(size, bold=False):
    face = pygame.font.Font(str(ASSETS / "nunito.ttf"), size)
    face.bold = bold
    return face


def wrapped_lines(text, size, width, bold=False):
    face = font(size, bold)
    lines = []
    for paragraph in text.splitlines() or [""]:
        line = ""
        for word in paragraph.split():
            candidate = f"{line} {word}" if line else word
            if line and face.size(candidate)[0] > width:
                lines.append(line)
                line = word
            else:
                line = candidate
        lines.append(line)
    return lines


def put(surface, text, x, y, size=22, color=INK, bold=False, width=None):
    face = font(size, bold)
    lines = [text] if width is None else wrapped_lines(text, size, width, bold)
    for line in lines:
        surface.blit(face.render(line, True, color), (x, y))
        y += face.get_linesize()
    return y


def box(surface, area, color, radius=18, border=None):
    pygame.draw.rect(surface, color, area, border_radius=radius)
    if border:
        pygame.draw.rect(surface, border, area, 1, border_radius=radius)


def browser_window():
    if sys.platform == "emscripten":
        import platform

        return platform.window
    return None


class ScenarioGame:
    def __init__(self, window):
        self.window = window
        self.scenarios = load_scenarios()
        self.hero = pygame.image.load(str(ASSETS / "hero.jpg")).convert()
        self.hero_thumb = pygame.transform.smoothscale(self.hero, (375, 250))
        self.scenario = None
        self.choices = []
        self.result = None
        self.view = "menu"
        self.focus = 0
        self.targets = []
        self.antirepeat_until = 0
        self.save_hint = ""
        self.compact = False
        self.canvas = None
        self.viewport = pygame.Rect(0, 0, 1, 1)
        if window is not None:
            initial = parse_qs(str(window.location.search).lstrip("?")).get("scenario", [""])[0]
            if initial in self.scenarios:
                self.start(initial)

    def move_to(self, view):
        self.view = view
        self.focus = 0
        self.targets = []
        self.antirepeat_until = time.monotonic() + 0.12

    def start(self, code):
        self.scenario = self.scenarios[code]
        self.choices = []
        self.result = evaluate_path(self.scenario, self.choices, require_complete=False)
        self.save_hint = ""
        self.move_to("play")

    def choose(self, choice):
        self.choices.append(choice)
        self.result = evaluate_path(self.scenario, self.choices, require_complete=False)
        self.move_to("feedback")

    def continue_path(self):
        if self.result["complete"]:
            self.save_completion()
            self.move_to("result")
        else:
            self.move_to("play")

    def save_completion(self):
        self.save_hint = "Bạn có thể chọn một tình huống khác để luyện tiếp."
        if self.window is None or self.window.parent == self.window:
            return
        payload = {
            "type": "cybersafe-scenario-completed",
            "scenario_code": self.scenario["code"],
            "choices": self.choices,
            "client_key": str(uuid4()),
        }
        try:
            self.window.parent.postMessage(json.dumps(payload), self.window.location.origin)
        except Exception as exc:
            print("The browser could not send this result:", type(exc).__name__)
            self.save_hint = "Không gửi được kết quả lên trang web."
        else:
            self.save_hint = "Thông báo lưu kết quả xuất hiện bên ngoài khung trò chơi."

    def button(self, area, label, action, *, fill=CARD, ink=INK, number=None, caption=None):
        area = pygame.Rect(area)
        selected = self.focus == len(self.targets)
        self.targets.append((area, action))
        outline = GREEN if selected else LINE
        box(self.canvas, area, fill, 14, outline)
        if selected:
            pygame.draw.rect(self.canvas, outline, area, 3, border_radius=14)
        text_x = area.x + 16
        if number is not None:
            marker = pygame.Rect(area.x + 14, area.centery - 17, 36, 34)
            box(self.canvas, marker, MINT, 10)
            put(self.canvas, str(number), marker.x + 10, marker.y + 3, 20, FOREST, True)
            text_x = marker.right + 13
        limit = area.right - text_x - 14
        if caption:
            layout_y = put(self.canvas, label, text_x, area.y + 10, 23, ink, True, limit)
            put(self.canvas, caption, text_x, layout_y + 2, 18, MUTED, False, limit)
        else:
            line_count = len(wrapped_lines(label, 22, limit, True))
            layout_y = area.centery - line_count * font(22, True).get_linesize() // 2
            put(self.canvas, label, text_x, layout_y, 22, ink, True, limit)

    def header(self):
        box(self.canvas, (28, 22, 55, 53), FOREST, 14)
        put(self.canvas, "CS", 40, 33, 22, PAPER, True)
        put(self.canvas, "CyberSafe Chibi", 98, 22, 27, INK, True)
        put(self.canvas, "Mô phỏng an toàn số", 99, 54, 17, MUTED)
        pygame.draw.line(self.canvas, LINE, (28, 87), (self.width - 28, 87))

    def draw_menu(self):
        span = self.width - 56
        hero_height = 170 if self.compact else 186
        banner = pygame.Rect(28, 108, span, hero_height)
        box(self.canvas, banner, FOREST, 23)
        copy_width = banner.width - 52
        if not self.compact:
            frame = pygame.Rect(banner.right - 324, banner.y + 9, 311, banner.height - 18)
            crop = pygame.Rect(24, 32, frame.width, frame.height)
            self.canvas.blit(self.hero_thumb, frame.topleft, crop)
            copy_width -= 294
        y = put(self.canvas, "Chọn cách xử lý.", 51, 128, 38, PAPER, True, copy_width)
        y = put(self.canvas, "Theo dõi hậu quả.", 51, y, 38, "#d7efb5", True, copy_width)
        put(self.canvas, "Năm tình huống thực hành an toàn số.", 52, y + 7, 20, "#dce9dd", False, copy_width)
        y = put(self.canvas, "Chọn một chiến dịch", 28, banner.bottom + 21, 27, INK, True) + 9
        cols = 1 if self.compact else 2
        gap = 12
        card_width = (span - (cols - 1) * gap) // cols
        card_height = 106 if self.compact else 95
        for index, campaign in enumerate(self.scenarios.values()):
            x = 28 + (index % cols) * (card_width + gap)
            top = y + (index // cols) * (card_height + gap)
            self.button((x, top, card_width, card_height), campaign["title"],
                        ("start", campaign["code"]), fill=ACCENTS[index % len(ACCENTS)],
                        number=index + 1, caption=campaign["theme"])
        put(self.canvas, "Chuột hoặc Tab để chọn · Enter để xác nhận", 28,
            self.height - 37, 17, MUTED)

    def draw_play(self):
        node = self.scenario["nodes"][self.result["current_node"]]
        span = self.width - 56
        turn = len(self.choices) + 1
        y = put(self.canvas, f"{self.scenario['title']}  ·  Lựa chọn {turn}", 28, 108,
                20, GREEN, True, span) + 8
        y = put(self.canvas, node["title"], 28, y, 40, INK, True, span) + 19
        lines = wrapped_lines(node["text"], 23, span - 42)
        panel_height = len(lines) * font(23).get_linesize() + 38
        box(self.canvas, (28, y, span, panel_height), CARD, 18, LINE)
        put(self.canvas, node["text"], 50, y + 17, 23, INK, False, span - 44)
        y += panel_height + 23
        y = put(self.canvas, "Bạn sẽ làm gì?", 29, y, 23, INK, True) + 10
        for index, choice in enumerate(node["choices"]):
            height = max(68, len(wrapped_lines(choice["label"], 22, span - 83)) * font(22).get_linesize() + 22)
            self.button((28, y, span, height), choice["label"], ("choose", choice["id"]), number=index + 1)
            y += height + 10
        self.button((28, self.height - 70, 175, 45), "Về chiến dịch", ("menu",))
        put(self.canvas, f"Rủi ro tích lũy: {self.result['risk']}", 223, self.height - 57, 19, MUTED, True)

    def draw_feedback(self):
        last = self.result["history"][-1]
        span = self.width - 56
        y = put(self.canvas, "Hậu quả của lựa chọn", 28, 111, 39, INK, True, span) + 14
        risky = last["risk"] > 0
        put(self.canvas, f"+{last['risk']} điểm rủi ro" if risky else "0 điểm rủi ro",
            30, y, 23, RUST if risky else GREEN, True)
        y += 43
        lines = wrapped_lines(last["outcome"], 25, span - 44)
        panel_height = len(lines) * font(25).get_linesize() + 34
        box(self.canvas, (28, y, span, panel_height), RISK if risky else MINT, 18)
        put(self.canvas, last["outcome"], 50, y + 15, 25, INK, True, span - 44)
        y += panel_height + 24
        y = put(self.canvas, "Bài học", 28, y, 25, INK, True) + 7
        y = put(self.canvas, last["lesson"], 28, y, 23, MUTED, False, span) + 22
        deductions = [f"{label} -{last['costs'][key]}" for key, label in DIMENSIONS.items() if last["costs"][key]]
        if deductions:
            put(self.canvas, "  ·  ".join(deductions), 28, y, 20, RUST, True, span)
        button_label = "Xem tổng kết" if self.result["complete"] else "Tiếp tục theo nhánh này"
        self.button((28, self.height - 88, 359, 57), button_label, ("continue",), fill=FOREST, ink=PAPER)

    def draw_result(self):
        result = self.result
        span = self.width - 56
        y = put(self.canvas, "Đã hoàn thành mô phỏng", 28, 111, 39, INK, True, span) + 4
        y = put(self.canvas, self.scenario["title"], 28, y, 23, MUTED, True, span) + 18
        box(self.canvas, (28, y, span, 83), FOREST, 18)
        put(self.canvas, f"{result['score']}/100", 47, y + 9, 40, PAPER, True)
        put(self.canvas, f"{result['risk']} điểm rủi ro", 253, y + 25, 23, "#d7efb5", True)
        y += 102
        columns = 2 if self.compact else 4
        width = (span - (columns - 1) * 10) // columns
        for index, (key, label) in enumerate(DIMENSIONS.items()):
            x = 28 + (index % columns) * (width + 10)
            top = y + (index // columns) * 85
            box(self.canvas, (x, top, width, 75), CARD, 14, LINE)
            put(self.canvas, str(result["dimensions"][key]), x + 14, top + 4, 28, GREEN, True)
            put(self.canvas, label, x + 14, top + 42, 16, MUTED, True)
        y += (4 // columns) * 85 + 10
        y = put(self.canvas, "Tóm tắt lựa chọn", 28, y, 24, INK, True) + 7
        for step in result["history"]:
            label = f"{step['node_title']}  ·  +{step['risk']} rủi ro"
            y = put(self.canvas, label, 28, y, 19, MUTED, False, span) + 4
        put(self.canvas, self.save_hint, 28, self.height - 105, 17, MUTED, False, span)
        self.button((28, self.height - 67, 222, 49), "Đổi chiến dịch", ("menu",), fill=FOREST, ink=PAPER)
        self.button((270, self.height - 67, 162, 49), "Chơi lại", ("start", self.scenario["code"]))

    def draw(self, screen):
        display_width, display_height = screen.get_size()
        self.compact = display_width / max(1, display_height) < 0.95
        self.width, self.height = PORTRAIT if self.compact else DESKTOP
        size = (self.width, self.height)
        if self.canvas is None or self.canvas.get_size() != size:
            self.canvas = pygame.Surface(size).convert()
        self.canvas.fill(PAPER)
        self.targets = []
        self.header()
        {
            "menu": self.draw_menu, "play": self.draw_play,
            "feedback": self.draw_feedback, "result": self.draw_result,
        }[self.view]()
        scale = min(display_width / self.width, display_height / self.height)
        fitted = (max(1, int(self.width * scale)), max(1, int(self.height * scale)))
        self.viewport = pygame.Rect((0, 0), fitted)
        self.viewport.center = screen.get_rect().center
        screen.fill(PAPER)
        frame = self.canvas if fitted == size else pygame.transform.smoothscale(self.canvas, fitted)
        screen.blit(frame, self.viewport.topleft)
        pygame.display.flip()

    def activate(self, index):
        if index < 0 or index >= len(self.targets) or time.monotonic() < self.antirepeat_until:
            return
        _, (action, *args) = self.targets[index]
        if action == "menu":
            self.move_to("menu")
        elif action == "start":
            self.start(*args)
        elif action == "choose":
            self.choose(*args)
        elif action == "continue":
            self.continue_path()

    def handle_event(self, event):
        if event.type in (pygame.MOUSEMOTION, pygame.MOUSEBUTTONDOWN):
            if not self.viewport.collidepoint(event.pos):
                return
            x = (event.pos[0] - self.viewport.x) * self.width / self.viewport.width
            y = (event.pos[1] - self.viewport.y) * self.height / self.viewport.height
            for index, (area, _) in enumerate(self.targets):
                if area.collidepoint(x, y):
                    self.focus = index
                    if event.type == pygame.MOUSEBUTTONDOWN and event.button == 1:
                        self.activate(index)
                    return
        if event.type != pygame.KEYDOWN or not self.targets:
            return
        if event.key in (pygame.K_TAB, pygame.K_UP, pygame.K_DOWN):
            back = event.key == pygame.K_UP or (event.key == pygame.K_TAB and event.mod & pygame.KMOD_SHIFT)
            self.focus = (self.focus + (-1 if back else 1)) % len(self.targets)
        elif event.key in (pygame.K_RETURN, pygame.K_KP_ENTER, pygame.K_SPACE):
            self.activate(self.focus)
        elif pygame.K_1 <= event.key <= pygame.K_5 and self.view in ("menu", "play"):
            index = event.key - pygame.K_1
            if index < len(self.targets) and self.targets[index][1][0] in ("start", "choose"):
                self.activate(index)
        elif event.key == pygame.K_ESCAPE:
            self.move_to("menu")


async def main():
    pygame.display.init()
    pygame.font.init()
    window = browser_window()
    if window is not None:
        compact = int(window.innerWidth) < 730
        screen = pygame.display.set_mode(PORTRAIT if compact else DESKTOP)
    else:
        screen = pygame.display.set_mode(DESKTOP, pygame.RESIZABLE)
    pygame.display.set_caption("CyberSafe Chibi | Mô phỏng an toàn số")
    game = ScenarioGame(window)
    clock = pygame.time.Clock()
    running = True
    while running:
        for event in pygame.event.get():
            if event.type == pygame.QUIT:
                running = False
            else:
                game.handle_event(event)
        game.draw(pygame.display.get_surface() or screen)
        if window is None:
            clock.tick(60)
        await asyncio.sleep(0)
    pygame.quit()


if __name__ == "__main__":
    asyncio.run(main())
