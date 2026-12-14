// SPDX-FileCopyrightText: 2023 Deminder <tremminder@gmail.com>
// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import UPowerGlib from 'gi://UPowerGlib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import { InjectionTracker } from './modules/sdt/injection.js';

import {
  BatteryDrawIcon,
  BInner,
  BStatusStyle,
  colorFromCssString,
  rgbaStr,
} from './modules/drawicon.js';
import { PowerManagerProxyMock } from './modules/mock.js';
import { debugMode } from './modules/util.js';

// Extract a `color:` declaration from an inline style string (as set e.g.
// by the Battery Power Mode Indicator extension) and parse it. Returns null
// when no parseable colour is present, so callers fall through to native
// power-profile or level-based colours.
function parseInlineColor(style) {
  if (!style) {
    return null;
  }
  const match = String(style).match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
  if (!match) {
    return null;
  }
  return colorFromCssString(match[1].replace(/!important\s*$/i, '').trim());
}

export default class BatteryIndicatorIcon extends Extension {
  setupDone = false;

  enable() {
    this.tracker = new InjectionTracker();
    this._settings = this.getSettings();

    // Port legacy setting names
    const legacyProps = {
      portrait: 'bold',
      plainportrait: 'plain',
    };
    const stylePropName = this._settings.get_string('status-style');
    if (stylePropName in legacyProps) {
      this._settings.set_string('status-style', legacyProps[stylePropName]);
    }

    const qs = Main.panel.statusArea.quickSettings;
    if ('_system' in qs) {
      this._setup(qs);
    } else {
      const injection = this.tracker.injectProperty(
        qs,
        '_addItems' in qs ? '_addItems' : '_addItemsBefore',
        (...args) => {
          if ('_system' in qs) {
            this._setup(qs);
            injection.clear();
          }
          injection.previous.call(qs, ...args);
        }
      );
    }
  }

  _setup(qs) {
    const settings = this._settings;
    const sysIndicator = qs._system;
    const { powerToggle } = sysIndicator._systemItem;
    if (debugMode) {
      // Debug: Replace the PowerManagerProxy by a mock with cycling values
      powerToggle._proxy_real = powerToggle._proxy;
      powerToggle._proxy = new PowerManagerProxyMock();
    }

    const proxy = powerToggle._proxy;
    this._proxy = proxy;
    this._theme = St.ThemeContext.get_for_stage(global.stage);

    const update = () => {
      if (this._proxy.IsPresent) {
        this._patch(sysIndicator, powerToggle);

        // Update properties of BatteryDrawIcons
        const height = this._theme.scaleFactor * 16; // panel.js::PANEL_ICON_SIZE === 16
        const width = Math.round(height * settings.get_double('icon-scale'));
        // Colour precedence is applied in BatteryDrawIcon: an externally
        // set inline colour on the indicator container wins over the
        // native power-profile colour, which wins over level colours.
        const externalColor = parseInlineColor(sysIndicator.style);
        const nativePowerColor = this._nativePowerColor(settings);
        let charging = this._proxy.State === UPowerGlib.DeviceState.CHARGING;
        let percentage = this._proxy.Percentage;
        const statusStyleStr = settings.get_string('status-style');

        const props = {
          height,
          width,
          percentage,
          statusStyle:
            statusStyleStr === 'bold'
              ? BStatusStyle.BOLD
              : statusStyleStr === 'slim'
              ? BStatusStyle.SLIM
              : statusStyleStr === 'plump'
              ? BStatusStyle.PLUMP
              : statusStyleStr === 'plain'
              ? BStatusStyle.PLAIN
              : BStatusStyle.CIRCLE,
          inner: charging
            ? BInner.CHARGING
            : settings.get_int('show-icon-text') === 1
            ? BInner.TEXT
            : settings.get_int('show-icon-text') === 2
            ? BInner.VTEXT
            : BInner.EMPTY,
          visible: statusStyleStr !== 'hidden',
          vertical: settings.get_string('icon-orientation') === 'vertical',
        };
        sysIndicator._drawicon.set(props);
        powerToggle._drawicon.set({
          ...props,
          // Percentage text is always shown next to powerToggle
          inner: charging ? BInner.CHARGING : BInner.EMPTY,
        });
        for (const drawicon of [
          sysIndicator._drawicon,
          powerToggle._drawicon,
        ]) {
          drawicon.powerColor = nativePowerColor;
          drawicon.externalColor = externalColor;
          drawicon.queue_repaint();
        }
        let style = '';
        if (statusStyleStr === 'hidden') {
          // Text only mode: Style existing percentage labels
          const colors = sysIndicator._drawicon.iconColors;
          style = charging
            ? `border-top: solid 3px ${rgbaStr(
                colors.foreground
              )}; padding-bottom: 3px; border-radius: 3px;`
            : percentage > 15
            ? ''
            : percentage > 5
            ? `color: ${rgbaStr(colors.warning)};`
            : `color: ${rgbaStr(colors.error)};`;
        }
        sysIndicator._percentageLabel.set_style(style);
        powerToggle._title.set_style(style);

        if (debugMode) {
          // Debug: Ensure that text label is updated by the mocked _proxy
          powerToggle._sync();
          // Debug: Show a big debug icon on the primary monitor
          const dbgIcon = sysIndicator._drawicondbg;
          dbgIcon.set({
            ...props,
            inner: BInner.CHARGING,
            height: 256,
            width: 256 * settings.get_double('icon-scale'),
          });
          const monitor = Main.layoutManager.primaryMonitor;
          dbgIcon.set_position(
            monitor.x + Math.floor(monitor.width / 2 - dbgIcon.width / 2),
            monitor.y + Math.floor(monitor.height / 2 - dbgIcon.height / 2)
          );
        }
      } else {
        this._unpatch(sysIndicator, powerToggle);
      }
    };
    // Connect proxy
    this._proxyId = this._proxy.connect(
      'g-properties-changed',
      update.bind(this)
    );

    // Connect theme
    this._themeId = this._theme.connect(
      'notify::scale-factor',
      update.bind(this)
    );
    this._themeChangedId = this._theme.connect('changed', update.bind(this));

    // Connect settings
    this._dsettingsId = sysIndicator._desktopSettings.connect(
      'changed::show-battery-percentage',
      update.bind(this)
    );
    this._settingsIds = [
      'status-style',
      'show-icon-text',
      'icon-scale',
      'icon-orientation',
      'power-saver-color',
      'power-saver-enabled',
      'power-balanced-color',
      'power-balanced-enabled',
      'power-performance-color',
      'power-performance-enabled',
    ].map(prop => settings.connect(`changed::${prop}`, update.bind(this)));

    // Repaint promptly when another extension sets/clears an inline
    // colour style on the indicator container.
    this._sysStyleId = sysIndicator.connect('style-changed', update.bind(this));

    // Track the active power profile via power-profiles-daemon. Any
    // failure (no provider on the bus, unknown profile) is swallowed:
    // _activeProfile stays null and level-based colours are used.
    this._activeProfile = null;
    this._powerProxy = null;
    this._powerProxyId = null;
    try {
      const powerProxy = new Gio.DBusProxy({
        g_bus_type: Gio.BusType.SYSTEM,
        g_name: 'net.hadess.PowerProfiles',
        g_object_path: '/net/hadess/PowerProfiles',
        g_interface_name: 'net.hadess.PowerProfiles',
      });
      this._powerProxy = powerProxy;
      powerProxy.init_async(GLib.PRIORITY_DEFAULT, null, (ppProxy, res) => {
        try {
          ppProxy.init_finish(res);
        } catch (e) {
          this._activeProfile = null;
          return;
        }
        if (!this.setupDone) {
          return;
        }
        this._activeProfile =
          ppProxy.get_cached_property('ActiveProfile')?.unpack() ?? null;
        this._powerProxyId = ppProxy.connect(
          'g-properties-changed',
          (ppProxy2, _changed) => {
            this._activeProfile =
              ppProxy2.get_cached_property('ActiveProfile')?.unpack() ??
              this._activeProfile;
            if (this.setupDone) {
              update();
            }
          }
        );
        update();
      });
    } catch (e) {
      this._powerProxy = null;
      this._activeProfile = null;
    }

    update();
    this.setupDone = true;
  }

  disable() {
    // Unlock-dialog session-mode required:
    // since the battery indicator is also visible in the unlock-dialog.
    // The user most likely expects the custom icon to appear in the unlock-dialog.
    this.tracker.clearAll();
    this.tracker = null;
    if (!this.setupDone) {
      return;
    }
    this.setupDone = false;
    const sysIndicator = Main.panel.statusArea.quickSettings._system;
    const { powerToggle } = sysIndicator._systemItem;

    // Disconnect proxy
    this._proxy.disconnect(this._proxyId);
    if ('_proxy_real' in powerToggle) {
      powerToggle._proxy.destroy();
      powerToggle._proxy = powerToggle._proxy_real;
      delete powerToggle._proxy_real;
    }
    this._proxy = null;
    this._proxyId = null;

    // Disconnect theme
    this._theme.disconnect(this._themeId);
    this._theme.disconnect(this._themeChangedId);
    this._themeChangedId = null;
    this._themeId = null;
    this._theme = null;

    // Disconnect settings
    sysIndicator._desktopSettings.disconnect(this._dsettingsId);
    this._dsettingsId = null;
    for (const hid of this._settingsIds) {
      this._settings.disconnect(hid);
    }
    this._settingsIds = null;
    this._settings = null;

    // Disconnect power-profile proxy and indicator style listener
    if (this._powerProxy && this._powerProxyId) {
      this._powerProxy.disconnect(this._powerProxyId);
    }
    this._powerProxyId = null;
    this._powerProxy = null;
    this._activeProfile = null;
    if (this._sysStyleId) {
      sysIndicator.disconnect(this._sysStyleId);
    }
    this._sysStyleId = null;

    this._unpatch(sysIndicator, powerToggle);
  }

  // Native power-profile colour for the active profile, or null when the
  // profile is unset/unknown or its colouring is disabled in preferences.
  _nativePowerColor(settings) {
    // ActiveProfile values mapped to their settings key prefixes:
    // power-saver -> power-saver-*, balanced -> power-balanced-*, etc.
    const prefixes = {
      'power-saver': 'power-saver',
      balanced: 'power-balanced',
      performance: 'power-performance',
    };
    const prefix = prefixes[this._activeProfile];
    if (!prefix) {
      return null;
    }
    if (!settings.get_boolean(`${prefix}-enabled`)) {
      return null;
    }
    return colorFromCssString(settings.get_string(`${prefix}-color`));
  }

  _patch(sysIndicator, powerToggle) {
    if (!('_drawicon' in sysIndicator)) {
      sysIndicator._drawicon = new BatteryDrawIcon({
        style_class: 'battery-indicator',
        idolWidget: sysIndicator._indicator,
      });
      // Compatibility shim: let the Battery Power Mode Indicator extension
      // find the drawn icon as a battery icon by name search.
      // eslint-disable-next-line camelcase
      sysIndicator._drawicon.icon_name = 'battery-indicator-icon';

      sysIndicator.replace_child(
        sysIndicator._indicator,
        sysIndicator._drawicon
      );

      powerToggle._drawicon = new BatteryDrawIcon({
        style_class: 'battery-quick-toggle',
        idolWidget: powerToggle._icon,
      });
      // eslint-disable-next-line camelcase
      powerToggle._drawicon.icon_name = 'battery-indicator-icon';
      powerToggle._box.replace_child(powerToggle._icon, powerToggle._drawicon);

      if (debugMode) {
        sysIndicator._drawicondbg = new BatteryDrawIcon({
          style_class: 'battery-indicator',
        });
        Main.uiGroup.add_child(sysIndicator._drawicondbg);
      }
    }
  }

  _unpatch(sysIndicator, powerToggle) {
    if ('_drawicon' in sysIndicator) {
      // Remove color style from percentage label
      sysIndicator._percentageLabel.set_style('');
      powerToggle._title.set_style('');

      powerToggle._box.replace_child(powerToggle._drawicon, powerToggle._icon);
      powerToggle._drawicon.destroy();
      delete powerToggle['_drawicon'];

      sysIndicator.replace_child(
        sysIndicator._drawicon,
        sysIndicator._indicator
      );
      sysIndicator._drawicon.destroy();
      delete sysIndicator['_drawicon'];

      powerToggle._sync();
      sysIndicator._sync();

      if (debugMode) {
        Main.uiGroup.remove_child(sysIndicator._drawicondbg);
        sysIndicator._drawicondbg.destroy();
        delete sysIndicator['_drawicondbg'];
      }
    }
  }
}
