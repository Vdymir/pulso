part of '../survey_ui.dart';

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
