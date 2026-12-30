<script setup lang="ts">
/** What something is, line by line. A value of several lines has one of its own for each. */
defineProps<{ facts: readonly { label: string; value: string | readonly string[] }[] }>();
</script>

<template>
  <dl>
    <div v-for="{ label, value } in facts" :key="label">
      <dt>{{ label }}</dt>
      <dd>
        <div v-for="line in [value].flat()" :key="line">{{ line }}</div>
      </dd>
    </div>
  </dl>
</template>

<style scoped>
dl {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
}

dl > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
}

dt {
  flex: none;
  max-width: 50%;
  color: rgb(var(--v-theme-muted));
}

dd {
  min-width: 0;
  max-height: 9em;
  margin: 0;
  overflow-wrap: anywhere;
  overflow-y: auto;
  text-align: end;
}
</style>
