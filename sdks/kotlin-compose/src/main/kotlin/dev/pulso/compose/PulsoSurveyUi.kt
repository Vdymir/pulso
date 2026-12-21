package dev.pulso.compose

import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Window
import android.view.WindowManager
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import dev.pulso.Pulso
import dev.pulso.PulsoSurvey
import dev.pulso.PulsoSurveyQuestion
import dev.pulso.PulsoSurveyQuestionType

/**
 * Texts of the survey UI. [default] reads them from the library's string resources (English, and
 * Spanish under `values-es`), so the device language picks them and an app can override any of them
 * with a string of the same name. Pass your own instance for other languages or wording.
 */
@Immutable
data class PulsoSurveyLabels(
    /** Announced by screen readers when the survey dialog opens. */
    val title: String,
    val submit: String,
    val dismiss: String,
    /** Shown under the prompt of a required question. */
    val required: String,
    /** Shown and announced under a required question left empty after Submit. */
    val requiredError: String,
    val textPlaceholder: String,
    /** How a screen reader reads a value of a rating or NPS scale: `%1$d` is the value, `%2$d` the highest. */
    val scaleValue: String,
) {
    fun valueDescription(value: Int, max: Int): String = String.format(scaleValue, value, max)

    companion object {
        @Composable
        fun default() =
            PulsoSurveyLabels(
                title = stringResource(R.string.pulso_survey_title),
                submit = stringResource(R.string.pulso_survey_submit),
                dismiss = stringResource(R.string.pulso_survey_dismiss),
                required = stringResource(R.string.pulso_survey_required),
                requiredError = stringResource(R.string.pulso_survey_required_error),
                textPlaceholder = stringResource(R.string.pulso_survey_text_placeholder),
                scaleValue = stringResource(R.string.pulso_survey_scale_value),
            )
    }
}

/**
 * Shows each survey that [client] opens through [Pulso.onSurvey], one at a time, in a
 * [PulsoSurveyDialog]. Put it once near the root of the screen; it stops listening when it leaves the
 * composition. Surveys without a trigger never open by themselves: show them with [PulsoSurveyDialog].
 */
@Composable
fun PulsoSurveyHost(client: Pulso, labels: PulsoSurveyLabels = PulsoSurveyLabels.default()) {
    var queue by rememberSaveable(stateSaver = surveyListSaver) { mutableStateOf(emptyList<PulsoSurvey>()) }
    DisposableEffect(client) {
        // The SDK calls listeners on its worker thread; state changes happen on the main thread.
        val main = Handler(Looper.getMainLooper())
        val stop = client.onSurvey { survey -> main.post { if (queue.none { it.id == survey.id }) queue = queue + survey } }
        onDispose {
            stop()
            main.removeCallbacksAndMessages(null)
        }
    }
    val survey = queue.firstOrNull() ?: return
    key(survey.id) { PulsoSurveyDialog(survey, client, onClose = { queue = queue.filterNot { it.id == survey.id } }, labels) }
}

/**
 * Shows [survey] in a dialog that stays inside the safe drawing area, above system bars, cutouts and
 * the keyboard. It records `shown` once, `completed` with the answers on Submit, and `dismissed` on
 * Not now or Back, then calls [onClose]; remove the dialog from the composition there.
 */
@Composable
fun PulsoSurveyDialog(
    survey: PulsoSurvey,
    client: Pulso,
    onClose: () -> Unit,
    labels: PulsoSurveyLabels = PulsoSurveyLabels.default(),
) {
    val recorder = rememberRecorder(client, survey.id)
    Dialog(
        onDismissRequest = { if (recorder.dismiss()) onClose() },
        properties = DialogProperties(dismissOnClickOutside = false, usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val view = LocalView.current
        DisposableEffect(view) {
            (view.parent as? DialogWindowProvider)?.window?.let(::drawBehindSystemBars)
            onDispose {}
        }
        Box(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp), contentAlignment = Alignment.Center) {
            Surface(
                Modifier.widthIn(max = 560.dp).semantics { paneTitle = labels.title },
                shape = MaterialTheme.shapes.extraLarge,
                tonalElevation = 6.dp,
            ) {
                RecordedSurvey(survey, recorder, onClose, Modifier, labels)
            }
        }
    }
}

/**
 * Lays the dialog window over the whole screen, under the system bars and cutouts, like Compose UI
 * 1.8 and later do for `decorFitsSystemWindows = false`. Older Compose (1.7, which material3 1.3 uses)
 * leaves the window inside the system bars but measures the content at `screenHeightDp`, which on
 * Android 15 includes the bars: the content then ran past the window over the navigation bar, and
 * `safeDrawingPadding` saw no insets to keep it out. Covering the screen makes both sizes match and
 * gives the content the real system bar, cutout and keyboard insets.
 */
internal fun drawBehindSystemBars(window: Window) {
    window.addFlags(WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_INSET_DECOR)
    val attributes = window.attributes
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        attributes.fitInsetsTypes = 0
        attributes.fitInsetsSides = 0
    }
    window.attributes = attributes
}

/**
 * Draws [survey] inline, for apps that place it in their own sheet or screen. Like
 * [PulsoSurveyDialog], it records `shown` once and `completed` or `dismissed` through [client], then
 * calls [onClose]. Keep it inside the safe drawing area, for example with `Modifier.safeDrawingPadding()`.
 */
@Composable
fun PulsoSurveyView(
    survey: PulsoSurvey,
    client: Pulso,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    labels: PulsoSurveyLabels = PulsoSurveyLabels.default(),
) {
    RecordedSurvey(survey, rememberRecorder(client, survey.id), onClose, modifier, labels)
}

/**
 * The questions and buttons alone, without the SDK: [onSubmit] receives the answers keyed by question
 * ID, ready for [Pulso.completeSurvey], once every required question has one. Skipped optional
 * questions are left out.
 */
@Composable
fun PulsoSurveyForm(
    survey: PulsoSurvey,
    onSubmit: (Map<String, Any>) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    labels: PulsoSurveyLabels = PulsoSurveyLabels.default(),
) {
    // HashMap and ArrayList values are saved in the instance state, so answers survive rotation.
    var drafts by rememberSaveable(survey.id) { mutableStateOf<Map<String, Any>>(HashMap()) }
    var submitted by rememberSaveable(survey.id) { mutableStateOf(false) }
    val missing = if (submitted) missingRequired(survey, drafts) else emptyList()
    Column(
        modifier.verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(24.dp),
    ) {
        for (question in survey.questions) {
            key(question.id) {
                Question(question, drafts[question.id], question.id in missing, labels) { value ->
                    drafts = HashMap(drafts).apply { if (value == null) remove(question.id) else put(question.id, value) }
                }
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
            TextButton(onClick = onDismiss) { Text(labels.dismiss) }
            Button(
                onClick = {
                    submitted = true
                    if (missingRequired(survey, drafts).isEmpty()) onSubmit(answersOf(survey, drafts))
                },
            ) {
                Text(labels.submit)
            }
        }
    }
}

@Composable
private fun RecordedSurvey(
    survey: PulsoSurvey,
    recorder: SurveyRecorder,
    onClose: () -> Unit,
    modifier: Modifier,
    labels: PulsoSurveyLabels,
) {
    LaunchedEffect(recorder) { recorder.shown() }
    PulsoSurveyForm(
        survey,
        onSubmit = { if (recorder.complete(it)) onClose() },
        onDismiss = { if (recorder.dismiss()) onClose() },
        modifier,
        labels,
    )
}

/** One recorder per survey presentation, saved so rotation doesn't record `shown` again. */
@Composable
private fun rememberRecorder(client: Pulso, surveyId: String): SurveyRecorder =
    rememberSaveable(
        client,
        surveyId,
        saver = Saver(save = { arrayListOf(it.shown, it.finished) }, restore = { SurveyRecorder(client, surveyId, it[0], it[1]) }),
    ) {
        SurveyRecorder(client, surveyId)
    }

@Composable
private fun Question(
    question: PulsoSurveyQuestion,
    draft: Any?,
    missing: Boolean,
    labels: PulsoSurveyLabels,
    onChange: (Any?) -> Unit,
) {
    Column(
        Modifier.semantics { if (missing) error(labels.requiredError) },
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column {
            Text(question.prompt, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
            if (question.required) {
                Text(labels.required, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        when (question.type) {
            PulsoSurveyQuestionType.RATING,
            PulsoSurveyQuestionType.NPS -> Scale(question, draft as? Int, labels, onChange)
            PulsoSurveyQuestionType.SINGLE ->
                Column(Modifier.selectableGroup()) {
                    for (choice in question.choices) {
                        val selected = draft == choice
                        ChoiceRow(choice, Modifier.selectable(selected, role = Role.RadioButton) { onChange(choice) }) {
                            RadioButton(selected = selected, onClick = null)
                        }
                    }
                }
            PulsoSurveyQuestionType.MULTIPLE ->
                Column {
                    for (choice in question.choices) {
                        val checked = (draft as? Collection<*>)?.contains(choice) == true
                        val toggleable = Modifier.toggleable(checked, role = Role.Checkbox) { onChange(toggle(draft, choice).ifEmpty { null }) }
                        ChoiceRow(choice, toggleable) { Checkbox(checked = checked, onCheckedChange = null) }
                    }
                }
            PulsoSurveyQuestionType.TEXT ->
                OutlinedTextField(
                    value = draft as? String ?: "",
                    onValueChange = { onChange(it.take(MAX_TEXT).ifEmpty { null }) },
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = question.prompt },
                    placeholder = { Text(labels.textPlaceholder) },
                    isError = missing,
                    minLines = 3,
                )
        }
        if (missing) {
            Text(
                labels.requiredError,
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Scale(question: PulsoSurveyQuestion, value: Int?, labels: PulsoSurveyLabels, onChange: (Any?) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FlowRow(
            Modifier.selectableGroup(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            for (option in question.scale) {
                val selected = value == option
                val colors = MaterialTheme.colorScheme
                val shape = RoundedCornerShape(12.dp)
                Box(
                    Modifier.size(48.dp)
                        .background(if (selected) colors.primary else colors.surface, shape)
                        .border(1.dp, if (selected) colors.primary else colors.outline, shape)
                        .selectable(selected, role = Role.RadioButton) { onChange(option) }
                        .semantics { contentDescription = labels.valueDescription(option, question.scale.last) },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(option.toString(), color = if (selected) colors.onPrimary else colors.onSurface)
                }
            }
        }
        if (question.lowLabel != null || question.highLabel != null) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                val style = MaterialTheme.typography.bodySmall
                val color = MaterialTheme.colorScheme.onSurfaceVariant
                Text("${question.scale.first} · ${question.lowLabel.orEmpty()}", style = style, color = color)
                Text("${question.highLabel.orEmpty()} · ${question.scale.last}", style = style, color = color)
            }
        }
    }
}

@Composable
private fun ChoiceRow(text: String, modifier: Modifier, control: @Composable () -> Unit) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        control()
        Spacer(Modifier.width(12.dp))
        Text(text, style = MaterialTheme.typography.bodyLarge)
    }
}

/** Saves the host's pending surveys as lists of plain values, which fit in the instance state. */
internal val surveyListSaver: Saver<List<PulsoSurvey>, Any> =
    Saver(save = { surveys -> ArrayList(surveys.map(::encodeSurvey)) }, restore = { saved -> (saved as List<*>).map(::decodeSurvey) })

internal fun encodeSurvey(survey: PulsoSurvey): ArrayList<Any?> =
    arrayListOf(
        survey.id,
        survey.name,
        survey.trigger,
        ArrayList(
            survey.questions.map {
                arrayListOf(it.id, it.type.value, it.prompt, it.required, ArrayList(it.choices), it.lowLabel, it.highLabel)
            },
        ),
    )

internal fun decodeSurvey(saved: Any?): PulsoSurvey {
    val fields = saved as List<*>
    val questions =
        (fields[3] as List<*>).map {
            val q = it as List<*>
            PulsoSurveyQuestion(
                id = q[0] as String,
                type = PulsoSurveyQuestionType.entries.first { type -> type.value == q[1] },
                prompt = q[2] as String,
                required = q[3] as Boolean,
                choices = (q[4] as List<*>).map { choice -> choice as String },
                lowLabel = q[5] as String?,
                highLabel = q[6] as String?,
            )
        }
    return PulsoSurvey(fields[0] as String, fields[1] as String, fields[2] as String?, questions)
}
