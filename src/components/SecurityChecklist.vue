<script setup>
import { computed } from 'vue';
import FailureDetails from './FailureDetails.vue';

const props = defineProps({
  cases: { type: Array, required: true },
  results: { type: Object, default: null },
  showScore: { type: Boolean, default: true },
});

// Each Playwright title starts with its checklist id, e.g. "[S08] personal information protection".
const byId = computed(() => new Map((props.results?.rows || []).map((r) => [
  (/^\s*\[([^\]]+)\]/.exec(r.title || '')?.[1] || '').toUpperCase(),
  r,
])));
const resultOf = (id) => byId.value.get(id);
const rowClass = (id) => {
  const status = resultOf(id)?.status;
  return status === 'passed' ? 'pass' : status === 'failed' ? 'fail' : status === 'skipped' ? 'skip' : 'todo';
};
// "Skipped: not applicable" rows are outside the score, like the default test suite.
const scored = computed(() => props.cases.filter((c) => resultOf(c.id)?.status !== 'skipped'));
const passed = computed(() => scored.value.filter((c) => resultOf(c.id)?.status === 'passed').length);
</script>

<template>
  <div class="checklist-wrap">
    <div v-if="results && showScore" class="score">
      <span class="score-num">{{ passed }}<span>/{{ scored.length }}</span></span>
      <span class="score-label">passed</span>
      <div class="bar"><i :style="{ width: `${scored.length ? (passed / scored.length) * 100 : 0}%` }" /></div>
    </div>
    <ul class="checklist security-checklist">
      <li v-for="c in cases" :key="c.id" :class="rowClass(c.id)">
        <span class="mark" :aria-label="resultOf(c.id)?.status || 'not run'">
          <svg v-if="resultOf(c.id)?.status === 'passed'" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7" /></svg>
          <svg v-else-if="resultOf(c.id)?.status === 'failed'" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          <svg v-else-if="resultOf(c.id)?.status === 'skipped'" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 12h12" /></svg>
        </span>
        <div class="row-body">
          <div class="item">{{ c.title }}</div>
          <div class="evidence">{{ c.covers }}</div>
          <FailureDetails v-if="resultOf(c.id)?.error" :error="resultOf(c.id).error" />
          <div v-if="resultOf(c.id)?.skipReason" class="evidence">Skipped: {{ resultOf(c.id).skipReason }}</div>
          <div v-else-if="resultOf(c.id)?.status === 'passed'" class="evidence">Playwright check passed.</div>
          <div v-else-if="!results" class="evidence">Not run yet. Run the security tests to verify.</div>
        </div>
        <div class="row-tags"><span class="tag">{{ c.id }}</span></div>
      </li>
    </ul>
  </div>
</template>
