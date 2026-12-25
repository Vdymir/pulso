part of '../survey_ui.dart';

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
