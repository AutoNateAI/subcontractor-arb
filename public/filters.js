const filters = document.getElementById('filter-panel');
const mobile = matchMedia('(max-width: 830px)');
function resizeFilters(event) {
  filters.open = !event.matches;
}
resizeFilters(mobile);
mobile.addEventListener('change', resizeFilters);
