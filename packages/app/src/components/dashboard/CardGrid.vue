<script setup lang="ts">
/** Cards in order, in as many columns as there is room for. One with the class `wide` takes two. */
</script>

<template>
  <div class="room">
    <div class="cards"><slot /></div>
  </div>
</template>

<style scoped>
.room {
  container-type: inline-size;
}

.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
  align-items: start;
  gap: 16px;
}

/* As soon as there are two columns: twice 300px and the gap. */
@container (width >= 616px) {
  .cards > :slotted(.wide) {
    grid-column: span 2;
  }
}
</style>
