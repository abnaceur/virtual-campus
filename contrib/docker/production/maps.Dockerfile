FROM nginx:1.28.0-alpine@sha256:30f1c0d78e0ad60901648be663a710bdadf19e4c10ac6782c235200619158284
COPY contrib/docker/production/maps.conf /etc/nginx/conf.d/default.conf
COPY maps/1122-maps/my-map/map-1122-campus.json /usr/share/nginx/html/maps/1122-maps/map-1122-campus.json
COPY maps/1122-maps/my-map/src/assets/ /usr/share/nginx/html/maps/1122-maps/src/assets/
COPY maps/1122-maps/my-map/map.png maps/1122-maps/my-map/LICENSE.assets maps/1122-maps/my-map/LICENSE.map /usr/share/nginx/html/maps/1122-maps/
