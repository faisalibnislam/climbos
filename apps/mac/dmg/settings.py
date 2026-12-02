# dmgbuild settings for climbOS's disk image (make-dmg.mjs passes app, background, icon).
# The window and icon centres must match background.html: 640 x 400 points of art (the window adds Finder's 28-point
# title bar), icons at (180, 230) and (460, 230).
import os.path

app = defines["app"]  # noqa: F821 (dmgbuild provides `defines`)
app_name = os.path.basename(app)

format = "UDZO"
filesystem = "HFS+"
files = [app]
symlinks = {"Applications": "/Applications"}
icon = defines["icon"]  # noqa: F821
background = defines["background"]  # noqa: F821

window_rect = ((200, 120), (640, 428))
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
show_icon_preview = False
include_icon_view_settings = True
arrange_by = None
icon_size = 128
text_size = 13
label_pos = "bottom"
icon_locations = {app_name: (180, 230), "Applications": (460, 230)}
hide_extensions = [app_name]
