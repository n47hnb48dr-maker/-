set -e
D=$(cd "$(dirname "$0")" && pwd); R=$(cd $D/../.. && pwd); O=$D/out
mkdir -p $O
node $D/seed-node.js
node $D/make-nl.js
node $D/build.mjs
npx --prefix $D esbuild $R/web/js/app.js --bundle --format=iife --minify --target=es2022 --outfile=$O/app.js --log-level=warning
cp $D/src/index.html $D/src/app.html $D/src/demo-client.js $O/
P=$D/node_modules/@electric-sql/pglite/dist; cp $P/pglite.wasm $P/initdb.wasm $O/
base64 -w 0 $P/pglite.data > $O/pglite-data.b64.txt
base64 -w 0 $O/davylen-db.tar.gz > $O/davylen-db.b64.txt && rm $O/davylen-db.tar.gz
rm -f $O/pglite.data
mkdir -p $O/css $O/assets $O/shared $O/fonts $O/vendor/leaflet $O/vendor/markercluster $O/legal
sed "s#url('/assets/#url('../assets/#g" $R/web/css/style.css > $O/css/style.css
sed "s#url('/assets/#url('../assets/#g; s#url(/assets/#url(../assets/#g" $R/web/css/app.css > $O/css/app.css
rm -rf $O/assets; mkdir -p $O/assets; cp $R/web/assets/atelier.jpg $O/assets/; cp $R/shared/texts.js $O/shared/; cp $R/server/assets/fonts/*.ttf $O/fonts/
cp -r $R/node_modules/leaflet/dist/. $O/vendor/leaflet/; cp -r $R/node_modules/leaflet.markercluster/dist/. $O/vendor/markercluster/; rm -f $O/vendor/markercluster/*.txt
cp -r $R/legal/. $O/legal/
rm -f $O/vendor/leaflet/*.map $O/vendor/leaflet/leaflet-src* $O/vendor/markercluster/*.map $O/vendor/markercluster/*-src.js $O/legal/README.md
mkdir -p $O/vendor/pdfjs; cp $D/node_modules/pdfjs-dist/build/pdf.min.js $D/node_modules/pdfjs-dist/build/pdf.worker.min.js $O/vendor/pdfjs/
du -sh $O; find $O -type f | wc -l
