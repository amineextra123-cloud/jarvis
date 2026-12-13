#!/usr/bin/env python3
"""PySide6 + QtWebEngine native shell with Steam-style QSystemTrayIcon & desktop-wide floating orb."""
import os
import sys


def main() -> int:
    url = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else "http://127.0.0.1:3000"
    start_minimized = "--background" in sys.argv or "--minimized" in sys.argv

    from PySide6.QtCore import QPoint, Qt, QUrl
    from PySide6.QtGui import QAction, QColor, QIcon, QPainter, QPen
    from PySide6.QtWebEngineWidgets import QWebEngineView
    from PySide6.QtWidgets import QApplication, QMainWindow, QMenu, QSystemTrayIcon, QWidget

    app = QApplication(sys.argv)
    app.setQuitOnLastWindowClosed(False)

    icon_candidates = [
        os.path.join(os.environ.get("JARVIS_APP_ROOT", "."), "public", "assets", "aistudio", "29493017_89686308.png"),
        os.path.join(os.path.dirname(__file__), "..", "..", "public", "assets", "aistudio", "29493017_89686308.png"),
    ]
    app_icon = QIcon()
    for p in icon_candidates:
        if os.path.exists(p):
            app_icon = QIcon(p)
            break

    class DesktopFloatingOrb(QWidget):
        """Frameless always-on-top draggable orb visible across any workspace/monitor when main window closes."""
        def __init__(self, on_restore) -> None:
            super().__init__()
            self.on_restore = on_restore
            self._drag_pos: QPoint | None = None
            self._moved = False
            self.setWindowFlags(
                Qt.WindowType.FramelessWindowHint
                | Qt.WindowType.WindowStaysOnTopHint
                | Qt.WindowType.Tool
            )
            self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
            self.setFixedSize(64, 64)
            screen_geo = app.primaryScreen().availableGeometry()
            self.move(max(16, screen_geo.right() - 84), max(16, screen_geo.bottom() - 84))

        def paintEvent(self, _event) -> None:  # type: ignore[override]
            painter = QPainter(self)
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            painter.setBrush(QColor("#09090B"))
            painter.setPen(QPen(QColor("#FFFFFF"), 2.2))
            painter.drawEllipse(4, 4, 56, 56)
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.drawEllipse(16, 16, 32, 32)
            painter.setBrush(QColor("#FFFFFF"))
            painter.drawEllipse(28, 28, 8, 8)

        def mousePressEvent(self, event) -> None:  # type: ignore[override]
            if event.button() == Qt.MouseButton.LeftButton:
                self._drag_pos = event.globalPosition().toPoint() - self.frameGeometry().topLeft()
                self._moved = False

        def mouseMoveEvent(self, event) -> None:  # type: ignore[override]
            if self._drag_pos is not None and event.buttons() & Qt.MouseButton.LeftButton:
                self._moved = True
                self.move(event.globalPosition().toPoint() - self._drag_pos)

        def mouseReleaseEvent(self, _event) -> None:  # type: ignore[override]
            if self._drag_pos is not None and not self._moved:
                self.on_restore()
            self._drag_pos = None

    orb_ref: list[DesktopFloatingOrb] = []

    class JarvisMainWindow(QMainWindow):
        def __init__(self) -> None:
            super().__init__()
            self.force_quit = False
            self.setWindowTitle("JARVIS — MARK LVI")
            if not app_icon.isNull():
                self.setWindowIcon(app_icon)
            self.resize(1440, 900)
            self.view = QWebEngineView(self)
            self.view.load(QUrl(url))
            self.setCentralWidget(self.view)

        def restore_from_tray(self) -> None:
            if orb_ref:
                orb_ref[0].hide()
            self.showNormal()
            self.raise_()
            self.activateWindow()

        def closeEvent(self, event) -> None:  # type: ignore[override]
            if not self.force_quit:
                event.ignore()
                self.hide()
                if orb_ref:
                    orb_ref[0].show()
            else:
                event.accept()

    win = JarvisMainWindow()
    orb = DesktopFloatingOrb(win.restore_from_tray)
    orb_ref.append(orb)

    if QSystemTrayIcon.isSystemTrayAvailable():
        tray = QSystemTrayIcon(app_icon, win)
        tray.setToolTip("JARVIS MARK LVI — Running in background")
        menu = QMenu()

        show_action = QAction("Open JARVIS HUD", win)
        show_action.triggered.connect(win.restore_from_tray)
        menu.addAction(show_action)

        website_action = QAction("Open Product Website", win)
        website_action.triggered.connect(lambda: (win.view.load(QUrl(f"{url}/#website")), win.restore_from_tray()))
        menu.addAction(website_action)

        menu.addSeparator()
        quit_action = QAction("Quit JARVIS Completely", win)

        def quit_app() -> None:
            win.force_quit = True
            orb.hide()
            tray.hide()
            app.quit()

        quit_action.triggered.connect(quit_app)
        menu.addAction(quit_action)

        tray.setContextMenu(menu)
        tray.activated.connect(
            lambda reason: win.restore_from_tray()
            if reason == QSystemTrayIcon.ActivationReason.Trigger
            else None
        )
        tray.show()

    if start_minimized:
        orb.show()
    else:
        win.show()

    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
