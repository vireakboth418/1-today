const app = require('../server/index.cjs');

module.exports = (request, response) => {
  const incomingUrl = new URL(request.url, 'http://localhost');
  const route = incomingUrl.searchParams.get('__route');

  if (route) {
    const query = new URLSearchParams(incomingUrl.searchParams);
    query.delete('__route');
    const queryString = query.toString();
    request.url = `${route}${queryString ? `?${queryString}` : ''}`;
  }

  return app(request, response);
};
