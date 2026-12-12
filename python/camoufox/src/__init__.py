"""Camoufox, the launcher's name before it became Camoucat: camoucore.camoucat
under it (camoucore.launcher.alias). Unlike upstream's, it does not warn."""

from camoucore.launcher.alias import alias

alias(globals(), "camoucore.camoucat")
