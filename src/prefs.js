// SPDX-FileCopyrightText: 2023 Deminder <tremminder@gmail.com>
// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import GObject from 'gi://GObject';

import {
  ExtensionPreferences,
  gettext as _,
} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const BatIconPrefsPage = GObject.registerClass(
  class BatIconPrefsPage extends Adw.PreferencesPage {
    constructor({ settings, ...props }) {
      super(props);

      this._settings = settings;
      this._dsettings = new Gio.Settings({
        schema_id: 'org.gnome.desktop.interface',
      });
      this._group = new Adw.PreferencesGroup();
      this.add(this._group);
      this._rows = {};

      this._addComboRow('style', _('Battery status icon style'), {
        bold: _('Bold'),
        slim: _('Slim'),
        plump: _('Plump'),
        plain: _('Plain'),
        circle: _('Circle'),
        text: _('Text'),
      });

      this._addComboRow('text', _('Battery percentage text'), {
        hidden: _('Hidden'),
        inside: _('Inside the icon'),
        insideVertical: _('Inside the icon (vertical)'),
        nextTo: _('Next to the icon'),
      });

      this._addSliderRow(
        'scale',
        _('Horizontal scale'),
        [1.0, 1.333, 1.618, 2.0]
      );

      // Modes are settings key prefixes: power-saver-*, power-balanced-*,
      // power-performance-*.
      for (const [mode, title] of [
        ['power-saver', _('Power saver colour')],
        ['power-balanced', _('Balanced colour')],
        ['power-performance', _('Performance colour')],
      ]) {
        this._addPowerRow(mode, title);
      }

      this._addComboRow('orientation', _('Orientation'), {
        vertical: _('Vertical'),
        horizontal: _('Horizontal'),
      });

      this._settingsSignalIds = [
        'status-style',
        'show-battery-percentage',
        'icon-scale',
        'icon-orientation',
        'power-saver-color',
        'power-saver-enabled',
        'power-balanced-color',
        'power-balanced-enabled',
        'power-performance-color',
        'power-performance-enabled',
      ].map(prop =>
        this._settings.connect(`changed::${prop}`, this._sync.bind(this))
      );
      this.connect('destroy', this._disconnectSettings.bind(this));
      this._sync();
    }

    _disconnectSettings() {
      for (const sid of this._settingsSignalIds) {
        this.settings.disconnect(sid);
      }
      this._settingsSignalIds = [];
    }

    _sync() {
      // Setting update
      this.__syncing = 1;
      const s = this._settings.get_string('status-style');
      const styleOpt = s !== 'hidden' ? s : 'text';
      this.setComboOption('style', styleOpt);

      const showIcon = styleOpt !== 'text';
      const showText = this._settings.get_int('show-icon-text');
      this.setComboOption(
        'text',
        showText === 1
          ? 'inside'
          : showText === 2
          ? 'insideVertical'
          : this._dsettings.get_boolean('show-battery-percentage')
          ? 'nextTo'
          : 'hidden',
        showIcon
      );

      // Orientation
      this.setComboOption(
        'orientation',
        this._settings.get_string('icon-orientation'),
        showIcon && styleOpt !== 'circle'
      );

      // Horizontal scaling
      this.setScaleOption(
        'scale',
        this._settings.get_double('icon-scale'),
        showIcon
      );

      this._syncPowerRows(showIcon);
      delete this.__syncing;
      this._updateSettings();
    }

    setComboOption(prop, opt, sensitive) {
      const [row, opts] = this._rows[prop];
      row.selected = Object.keys(opts).indexOf(opt);
      if (sensitive !== undefined) {
        row.sensitive = sensitive;
      }
    }

    setScaleOption(prop, value, sensitive) {
      const [row, adj] = this._rows[prop];
      adj._valid = value >= adj.lower && value <= adj.upper;
      if (adj._valid) {
        adj.value = value;
      }
      if (sensitive !== undefined) {
        row.sensitive = sensitive;
      }
    }

    _updateSettings() {
      if (this.__syncing) {
        // Skip updating settings during _sync
        return;
      }
      const [textOpt, styleOpt, orientOpt] = [
        'text',
        'style',
        'orientation',
      ].map(prop => {
        const [row, comboOpts] = this._rows[prop];
        return Object.keys(comboOpts)[row.selected];
      });
      this._dsettings.set_boolean(
        'show-battery-percentage',
        textOpt === 'nextTo' || styleOpt === 'text'
      );
      this._settings.set_int(
        'show-icon-text',
        textOpt === 'inside' ? 1 : textOpt === 'insideVertical' ? 2 : 0
      );
      this._settings.set_string(
        'status-style',
        styleOpt !== 'text' ? styleOpt : 'hidden'
      );
      this._settings.set_string('icon-orientation', orientOpt);

      const [__, scaleAdj] = this._rows['scale'];
      if (scaleAdj._valid) {
        this._settings.set_double('icon-scale', scaleAdj.value);
      }
    }

    _addComboRow(prop, title, options) {
      const model = new Gtk.StringList();
      for (const opt of Object.values(options)) {
        model.append(opt);
      }
      const row = new Adw.ComboRow({
        title,
        model,
        selected: 0,
      });
      this._rows[prop] = [row, options];
      row.connect('notify::selected', this._updateSettings.bind(this));
      this._group.add(row);
    }

    _addSliderRow(prop, title, marks, lower = 1.0, upper = 2.0) {
      const adjustment = new Gtk.Adjustment({
        lower,
        upper,
        step_increment: 0.001,
      });
      const slider = new Gtk.Scale({
        valign: Gtk.Align.END,
        orientation: Gtk.Orientation.HORIZONTAL,
        widthRequest: 250,
        drawValue: true,
        valuePos: Gtk.PositionType.TOP,
        digits: 3,
        adjustment,
      });
      const percentageFmt = v => `${(100 * v).toFixed(0)}%`;
      slider.set_format_value_func((__, v) => percentageFmt(v));
      for (const mark of marks) {
        slider.add_mark(mark, Gtk.PositionType.BOTTOM, percentageFmt(mark));
      }
      const row = new Adw.ActionRow({
        title,
        activatableWidget: slider,
      });
      row.add_suffix(slider);
      this._rows[prop] = [row, adjustment];
      adjustment.connect('notify::value', () => {
        // Support externally configured scale
        adjustment._valid = true;
        this._updateSettings();
      });
      this._group.add(row);
    }

    _addPowerRow(mode, title) {
      if (!this._powerRows) {
        this._powerRows = {};
      }
      const row = new Adw.ActionRow({ title });
      const toggle = new Gtk.Switch({ valign: Gtk.Align.CENTER });
      toggle.connect('notify::active', () => {
        if (this.__syncing) {
          return;
        }
        this._settings.set_boolean(`${mode}-enabled`, toggle.active);
      });
      const colorButton = new Gtk.ColorButton({ valign: Gtk.Align.CENTER });
      colorButton.connect('color-set', () => {
        if (this.__syncing) {
          return;
        }
        const rgba = colorButton.get_rgba();
        const hex = channel =>
          Math.round(Math.min(1, Math.max(0, channel)) * 255)
            .toString(16)
            .padStart(2, '0');
        this._settings.set_string(
          `${mode}-color`,
          `#${hex(rgba.red)}${hex(rgba.green)}${hex(rgba.blue)}`.toUpperCase()
        );
      });
      row.add_suffix(toggle);
      row.add_suffix(colorButton);
      this._powerRows[mode] = { row, toggle, colorButton };
      this._group.add(row);
    }

    _syncPowerRows(sensitive) {
      if (!this._powerRows) {
        return;
      }
      for (const [mode, { row, toggle, colorButton }] of Object.entries(
        this._powerRows
      )) {
        toggle.active = this._settings.get_boolean(`${mode}-enabled`);
        const rgba = new Gdk.RGBA();
        if (rgba.parse(this._settings.get_string(`${mode}-color`))) {
          colorButton.set_rgba(rgba);
        }
        row.sensitive = sensitive;
      }
    }
  }
);

export default class ShutdownTimerPreferences extends ExtensionPreferences {
  /**
   * Fill the preferences window with preferences.
   *
   * The default implementation adds the widget
   * returned by getPreferencesWidget().
   *
   * @param {Adw.PreferencesWindow} window - the preferences window
   */
  fillPreferencesWindow(window) {
    const page = new BatIconPrefsPage({ settings: this.getSettings() });

    window.default_width = 500;
    window.default_height = 350;
    window.add(page);
  }
}
