/// An optional, ready-to-use survey form for Flutter apps that don't draw surveys themselves.
///
/// Import it next to the SDK: `import 'package:pulso_sdk/survey_ui.dart';`. It only uses the
/// headless calls of [Pulso] ([Pulso.onSurvey], [Pulso.surveyShown], [Pulso.dismissSurvey] and
/// [Pulso.completeSurvey]), so it follows analytics consent and [Pulso.close] exactly like them.
library;

import 'dart:async';
import 'dart:ui' as ui;
import 'package:flutter/services.dart';
// Keep compatibility with Flutter releases before the Material library split.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'pulso_sdk.dart';

/// How a survey form ended: [PulsoSurveyCompleted] or [PulsoSurveyDismissed].
sealed class PulsoSurveyOutcome {
  const PulsoSurveyOutcome();
}

/// The person submitted the survey. [answers] are keyed by question ID, as sent to [Pulso.completeSurvey].
final class PulsoSurveyCompleted extends PulsoSurveyOutcome {
  final Map<String, Object> answers;
  const PulsoSurveyCompleted(this.answers);
}

/// The person closed the survey without submitting it.
final class PulsoSurveyDismissed extends PulsoSurveyOutcome {
  const PulsoSurveyDismissed();
}

/// Texts of the survey form. Start from [english] or [spanish] and replace any of them with
/// [copyWith]. Survey names, prompts, choices and scale labels come from the dashboard.
@immutable
class PulsoSurveyLabels {
  final String submit, dismiss, required, requiredError, textPlaceholder, multipleHint;

  /// Accessibility label of a scale value, such as "4 of 5".
  final String Function(int value, int max) scaleValue;

  const PulsoSurveyLabels(
      {required this.submit,
      required this.dismiss,
      required this.required,
      required this.requiredError,
      required this.textPlaceholder,
      required this.multipleHint,
      required this.scaleValue});

  static String _englishScale(int value, int max) => '$value of $max';
  static String _spanishScale(int value, int max) => '$value de $max';

  static const english = PulsoSurveyLabels(
      submit: 'Submit',
      dismiss: 'Not now',
      required: 'Required',
      requiredError: 'Please answer this question.',
      textPlaceholder: 'Your answer',
      multipleHint: 'Select all that apply.',
      scaleValue: _englishScale);

  static const spanish = PulsoSurveyLabels(
      submit: 'Enviar',
      dismiss: 'Ahora no',
      required: 'Obligatoria',
      requiredError: 'Responde esta pregunta.',
      textPlaceholder: 'Tu respuesta',
      multipleHint: 'Elige todas las que apliquen.',
      scaleValue: _spanishScale);

  /// [spanish] for a Spanish locale, [english] otherwise.
  static PulsoSurveyLabels forLocale(ui.Locale locale) => locale.languageCode == 'es' ? spanish : english;

  /// The labels for the app's locale where [context] is, or the device's when the app has none.
  static PulsoSurveyLabels of(BuildContext context) =>
      forLocale(Localizations.maybeLocaleOf(context) ?? ui.PlatformDispatcher.instance.locale);

  PulsoSurveyLabels copyWith(
          {String? submit,
          String? dismiss,
          String? required,
          String? requiredError,
          String? textPlaceholder,
          String? multipleHint,
          String Function(int value, int max)? scaleValue}) =>
      PulsoSurveyLabels(
          submit: submit ?? this.submit,
          dismiss: dismiss ?? this.dismiss,
          required: required ?? this.required,
          requiredError: requiredError ?? this.requiredError,
          textPlaceholder: textPlaceholder ?? this.textPlaceholder,
          multipleHint: multipleHint ?? this.multipleHint,
          scaleValue: scaleValue ?? this.scaleValue);
}

/// Opens [survey] in a modal bottom sheet and returns how it ended. Closing the sheet without
/// submitting, by dragging it down, tapping outside or going back, records it as dismissed.
Future<PulsoSurveyOutcome> showPulsoSurvey(BuildContext context,
    {required Pulso client, required PulsoSurvey survey, PulsoSurveyLabels? labels}) async {
  PulsoSurveyOutcome? outcome;
  await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheet) => Padding(
          // Keeps the text field above the keyboard.
          padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(sheet).bottom),
          child: PulsoSurveyForm(
              client: client,
              survey: survey,
              labels: labels,
              onFinish: (result) {
                outcome = result;
                Navigator.of(sheet).pop();
              })));
  final result = outcome;
  if (result != null) return result;
  _record(client.dismissSurvey(survey.id));
  return const PulsoSurveyDismissed();
}

/// Outcomes are stored on the device before the SDK tries to send them, so the form never waits
/// for the network.
void _record(Future<void> outcome) => unawaited(outcome.catchError((Object _) {}));

/// Opens each survey whose trigger is tracked in a bottom sheet, while this widget is mounted.
///
/// Place it below the app's [Navigator], for example around the home screen, or pass the app's
/// [navigatorKey] when it wraps the navigator in `MaterialApp.builder`. One survey is open at a time:
/// one that fires while another is open isn't shown, and stays available from [Pulso.surveys].
class PulsoSurveys extends StatefulWidget {
  final Pulso client;
  final Widget child;

  /// Texts of the form; null follows the app's locale ([PulsoSurveyLabels.of]).
  final PulsoSurveyLabels? labels;

  /// The navigator that shows the sheet, when it isn't an ancestor of this widget.
  final GlobalKey<NavigatorState>? navigatorKey;

  /// Called after each survey closes.
  final void Function(PulsoSurvey survey, PulsoSurveyOutcome outcome)? onFinish;

  const PulsoSurveys(
      {super.key, required this.client, required this.child, this.labels, this.navigatorKey, this.onFinish});

  @override
  State<PulsoSurveys> createState() => _PulsoSurveysState();
}

class _PulsoSurveysState extends State<PulsoSurveys> {
  void Function()? _stop;
  bool _open = false;

  @override
  void initState() {
    super.initState();
    _stop = widget.client.onSurvey(_show);
  }

  @override
  void didUpdateWidget(PulsoSurveys old) {
    super.didUpdateWidget(old);
    if (!identical(old.client, widget.client)) {
      _stop?.call();
      _stop = widget.client.onSurvey(_show);
    }
  }

  @override
  void dispose() {
    _stop?.call();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;

  Future<void> _show(PulsoSurvey survey) async {
    if (_open || !mounted) return;
    final navigator = widget.navigatorKey?.currentState ?? Navigator.maybeOf(context);
    if (navigator == null) return;
    _open = true;
    try {
      final outcome =
          await showPulsoSurvey(navigator.context, client: widget.client, survey: survey, labels: widget.labels);
      if (mounted) widget.onFinish?.call(survey, outcome);
    } finally {
      _open = false;
    }
  }
}

/// A form for one survey: every question with a control for its type, **Submit** and **Not now**.
///
/// It records [Pulso.surveyShown] once when it first appears, checks required questions before
/// [Pulso.completeSurvey], and records [Pulso.dismissSurvey] for **Not now**. Only the first of
/// those two counts. [onFinish] runs after either, also without consent, so the app can close it.
class PulsoSurveyForm extends StatefulWidget {
  final Pulso client;
  final PulsoSurvey survey;

  /// Texts of the form; null follows the app's locale ([PulsoSurveyLabels.of]).
  final PulsoSurveyLabels? labels;
  final void Function(PulsoSurveyOutcome outcome)? onFinish;

  const PulsoSurveyForm({super.key, required this.client, required this.survey, this.labels, this.onFinish});

  @override
  State<PulsoSurveyForm> createState() => _PulsoSurveyFormState();
}

class _PulsoSurveyFormState extends State<PulsoSurveyForm> {
  /// The server's limit for a text answer, in UTF-16 code units (JavaScript's `String.length`).
  static const _maxText = 2000;
  final _numbers = <String, int>{};
  final _single = <String, String>{};
  final _multiple = <String, Set<String>>{};
  final _text = <String, TextEditingController>{};
  final _keys = <String, GlobalKey>{};
  Set<String> _missing = const {};
  bool _finished = false;

  List<PulsoSurveyQuestion> get _questions => widget.survey.questions;

  @override
  void initState() {
    super.initState();
    _record(widget.client.surveyShown(widget.survey.id));
  }

  @override
  void dispose() {
    for (final controller in _text.values) {
      controller.dispose();
    }
    super.dispose();
  }

  TextEditingController _controller(String id) => _text.putIfAbsent(id, TextEditingController.new);

  /// The answer to [q], or null when it has none.
  Object? _answer(PulsoSurveyQuestion q) {
    switch (q.type) {
      case PulsoSurveyQuestionType.rating:
      case PulsoSurveyQuestionType.nps:
        return _numbers[q.id];
      case PulsoSurveyQuestionType.single:
        return _single[q.id];
      case PulsoSurveyQuestionType.multiple:
        final picked = _multiple[q.id] ?? const <String>{};
        final ordered = q.choices.where(picked.contains).toList();
        return ordered.isEmpty ? null : ordered;
      case PulsoSurveyQuestionType.text:
        final value = _clipUtf16(_text[q.id]?.text.trim() ?? '', _maxText).trim();
        return value.isEmpty ? null : value;
    }
  }

  void _changed(String id, void Function() change) {
    if (_finished) return;
    setState(() {
      change();
      if (_missing.contains(id)) _missing = {..._missing}..remove(id);
    });
  }

  void _pick(String id, int value) => _changed(id, () => _numbers[id] = value);

  void _submit() {
    if (_finished) return;
    final answers = <String, Object>{};
    final missing = <String>{};
    for (final q in _questions) {
      final answer = _answer(q);
      if (answer != null) {
        answers[q.id] = answer;
      } else if (q.required) {
        missing.add(q.id);
      }
    }
    if (missing.isNotEmpty) {
      setState(() => _missing = missing);
      final first = _questions.firstWhere((q) => missing.contains(q.id));
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final target = _keys[first.id]?.currentContext;
        if (target != null && target.mounted) {
          unawaited(Scrollable.ensureVisible(target, duration: const Duration(milliseconds: 250)));
        }
      });
      return;
    }
    _finish(PulsoSurveyCompleted(Map.unmodifiable(answers)));
  }

  void _finish(PulsoSurveyOutcome outcome) {
    if (_finished) return;
    setState(() => _finished = true);
    _record(switch (outcome) {
      PulsoSurveyCompleted(:final answers) => widget.client.completeSurvey(widget.survey.id, answers),
      PulsoSurveyDismissed() => widget.client.dismissSurvey(widget.survey.id),
    });
    widget.onFinish?.call(outcome);
  }

  @override
  Widget build(BuildContext context) {
    final labels = widget.labels ?? PulsoSurveyLabels.of(context);
    final theme = Theme.of(context);
    final name = widget.survey.name.trim();
    return Material(
      type: MaterialType.transparency,
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            if (name.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(bottom: 16),
                child: Semantics(header: true, child: Text(name, style: theme.textTheme.titleLarge)),
              ),
            for (final q in _questions) _question(q, labels, theme),
            const SizedBox(height: 8),
            Wrap(
              alignment: WrapAlignment.end,
              spacing: 8,
              runSpacing: 8,
              children: [
                TextButton(
                    onPressed: _finished ? null : () => _finish(const PulsoSurveyDismissed()),
                    child: Text(labels.dismiss)),
                FilledButton(onPressed: _finished ? null : _submit, child: Text(labels.submit)),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _question(PulsoSurveyQuestion q, PulsoSurveyLabels labels, ThemeData theme) {
    final missing = _missing.contains(q.id);
    return Padding(
      key: _keys.putIfAbsent(q.id, GlobalKey.new),
      padding: const EdgeInsets.only(bottom: 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // The prompt and its "Required" mark are read together, as a header.
          MergeSemantics(
            child: Semantics(
              header: true,
              child: Text.rich(TextSpan(children: [
                TextSpan(text: q.prompt, style: theme.textTheme.titleMedium),
                if (q.required)
                  TextSpan(
                      text: '  ${labels.required}',
                      style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
              ])),
            ),
          ),
          const SizedBox(height: 8),
          switch (q.type) {
            PulsoSurveyQuestionType.rating => _scale(q, 1, 5, labels, theme),
            PulsoSurveyQuestionType.nps => _scale(q, 0, 10, labels, theme),
            PulsoSurveyQuestionType.single => _singleChoice(q, theme),
            PulsoSurveyQuestionType.multiple => _multipleChoice(q, labels),
            PulsoSurveyQuestionType.text => _textField(q, labels),
          },
          if (missing)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Semantics(
                liveRegion: true,
                child: Text(labels.requiredError,
                    style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error)),
              ),
            ),
        ],
      ),
    );
  }

  Widget _scale(PulsoSurveyQuestion q, int min, int max, PulsoSurveyLabels labels, ThemeData theme) {
    final selected = _numbers[q.id];
    final low = q.lowLabel, high = q.highLabel;
    String label(int value) {
      final end = value == min ? low : (value == max ? high : null);
      final base = labels.scaleValue(value, max);
      return end == null ? base : '$base, $end';
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 6,
          runSpacing: 6,
          children: [
            for (var value = min; value <= max; value++)
              Semantics(
                container: true,
                button: true,
                enabled: !_finished,
                selected: selected == value,
                label: label(value),
                excludeSemantics: true,
                onTap: _finished ? null : () => _pick(q.id, value),
                child: SizedBox(
                  width: 44,
                  height: 44,
                  child: value == selected
                      ? FilledButton(
                          style: FilledButton.styleFrom(padding: EdgeInsets.zero),
                          onPressed: _finished ? null : () => _pick(q.id, value),
                          child: Text('$value'))
                      : OutlinedButton(
                          style: OutlinedButton.styleFrom(padding: EdgeInsets.zero),
                          onPressed: _finished ? null : () => _pick(q.id, value),
                          child: Text('$value')),
                ),
              ),
          ],
        ),
        if (low != null || high != null)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            // Read with the values at each end instead.
            child: ExcludeSemantics(
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Flexible(child: Text(low ?? '', style: theme.textTheme.bodySmall)),
                  Flexible(child: Text(high ?? '', textAlign: TextAlign.end, style: theme.textTheme.bodySmall)),
                ],
              ),
            ),
          ),
      ],
    );
  }

  // Host apps do not need to bundle the Material Icons font.
  Widget _choiceIndicator(bool selected, ColorScheme colors) {
    final color = selected ? colors.primary : colors.onSurfaceVariant;
    return SizedBox.square(
      dimension: 24,
      child: Center(
        child: Container(
          width: 20,
          height: 20,
          decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: color, width: 2)),
          alignment: Alignment.center,
          child: selected
              ? Container(width: 10, height: 10, decoration: BoxDecoration(shape: BoxShape.circle, color: color))
              : null,
        ),
      ),
    );
  }

  Widget _singleChoice(PulsoSurveyQuestion q, ThemeData theme) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final choice in q.choices)
            Semantics(
              container: true,
              button: true,
              inMutuallyExclusiveGroup: true,
              checked: _single[q.id] == choice,
              enabled: !_finished,
              label: choice,
              excludeSemantics: true,
              onTap: _finished ? null : () => _changed(q.id, () => _single[q.id] = choice),
              child: InkWell(
                onTap: _finished ? null : () => _changed(q.id, () => _single[q.id] = choice),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 4),
                  child: Row(children: [
                    _choiceIndicator(_single[q.id] == choice, theme.colorScheme),
                    const SizedBox(width: 12),
                    Expanded(child: Text(choice)),
                  ]),
                ),
              ),
            ),
        ],
      );

  Widget _multipleChoice(PulsoSurveyQuestion q, PulsoSurveyLabels labels) {
    final picked = _multiple[q.id] ?? const <String>{};
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final choice in q.choices)
          MergeSemantics(
            child: Semantics(
              hint: labels.multipleHint,
              child: CheckboxListTile(
                value: picked.contains(choice),
                controlAffinity: ListTileControlAffinity.leading,
                contentPadding: EdgeInsets.zero,
                dense: true,
                title: Text(choice),
                onChanged: _finished
                    ? null
                    : (on) => _changed(q.id, () {
                          final next = {...picked};
                          on == true ? next.add(choice) : next.remove(choice);
                          _multiple[q.id] = next;
                        }),
              ),
            ),
          ),
      ],
    );
  }

  Widget _textField(PulsoSurveyQuestion q, PulsoSurveyLabels labels) => Semantics(
        label: q.prompt,
        child: TextField(
          controller: _controller(q.id),
          enabled: !_finished,
          minLines: 2,
          maxLines: 5,
          textCapitalization: TextCapitalization.sentences,
          inputFormatters: const [_Utf16LengthFormatter(_maxText)],
          decoration: InputDecoration(hintText: labels.textPlaceholder, border: const OutlineInputBorder()),
          onChanged: (_) => _changed(q.id, () {}),
        ),
      );
}

/// The longest start of [text] with at most [max] UTF-16 code units that doesn't split a character.
///
/// Dart strings count UTF-16 code units like the server does, so an emoji counts as 2 or more.
String _clipUtf16(String text, int max) {
  if (text.length <= max) return text;
  var end = 0;
  for (final character in text.characters) {
    if (end + character.length > max) break;
    end += character.length;
  }
  return text.substring(0, end);
}

/// Limits a field to [max] UTF-16 code units, the unit the server counts.
///
/// [LengthLimitingTextInputFormatter] counts characters (grapheme clusters) instead, so a text full of
/// emoji could pass the field and then be rejected by the server.
class _Utf16LengthFormatter extends TextInputFormatter {
  final int max;
  const _Utf16LengthFormatter(this.max);

  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    if (newValue.text.length <= max) return newValue;
    // A full field (no room for one more emoji) keeps its text instead of losing its end to the new input.
    if (oldValue.text.length <= max && oldValue.text.length > max - 2 && oldValue.selection.isCollapsed) {
      return oldValue;
    }
    final text = _clipUtf16(newValue.text, max);
    int clamp(int offset) => offset < text.length ? offset : text.length;
    final composing = newValue.composing;
    return TextEditingValue(
      text: text,
      selection: newValue.selection.copyWith(
        baseOffset: clamp(newValue.selection.baseOffset),
        extentOffset: clamp(newValue.selection.extentOffset),
      ),
      composing: !composing.isCollapsed && composing.start < text.length
          ? TextRange(start: composing.start, end: clamp(composing.end))
          : TextRange.empty,
    );
  }
}
