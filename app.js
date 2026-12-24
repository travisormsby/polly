import * as duckdb from 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm/+esm';
import * as maplibregl from 'https://cdn.jsdelivr.net/npm/maplibre-gl/+esm';

const name_div = document.getElementById('name')

const JSDELIVR_BUNDLES = duckdb.getJsDelivrBundles();

const PARQUET_PATH = './assets/us_states_cb_5m.parquet'

// Select a bundle based on browser checks
const bundle = await duckdb.selectBundle(JSDELIVR_BUNDLES);

const worker_url = URL.createObjectURL(
    new Blob([`importScripts("${bundle.mainWorker}");`], { type: 'text/javascript' })
);

// Instantiate the asynchronous version of DuckDB-Wasm
const worker = new Worker(worker_url);
const logger = new duckdb.ConsoleLogger();
const db = new duckdb.AsyncDuckDB(logger, worker);
await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
URL.revokeObjectURL(worker_url);

// Open a connection and load spatial extension
const conn = await db.connect();
await conn.query('SELECT * FROM duckdb_coordinate_systems();');
await conn.query('INSTALL spatial; LOAD spatial;')

const fileUrl = new URL(PARQUET_PATH, window.location.href).href;
await db.registerFileURL('data.parquet', fileUrl, duckdb.DuckDBDataProtocol.HTTP, false)


// Use bbox hack to clamp Alaska to western hemisphere 
const initial_query = `
    SELECT 
        ST_AsGeoJSON(geom) AS geometry,
        ST_XMin(geom) AS min_x,
        ST_YMin(geom) AS min_y,
        LEAST(ST_XMax(geom), ST_XMin(geom) + 50) AS max_x,
        ST_YMax(geom) AS max_y,
        * EXCLUDE (geom)
    FROM read_parquet('data.parquet')
    USING SAMPLE 1 ROWS
`;

export async function generateFeatureCollection(query) {

    const result = await conn.query(query)
    const rows = result.toArray().map(row => row.toJSON())
    const firstRow = rows[0];
    const bbox = [firstRow.min_x, firstRow.min_y, firstRow.max_x, firstRow.max_y]
    const featureCollection = {
        type: 'FeatureCollection',
        features: rows.map(({ geometry, ...properties }) => ({
            type: 'Feature',
            geometry: JSON.parse(geometry),
            properties
        }))
    };

    return [bbox, featureCollection]
}

document.getElementById("new-polygon").addEventListener('click', async () => {
    const [newBbox, newFeatureCollection] = await generateFeatureCollection(initial_query)
    name_div.classList.add('hidden')
    const newName = newFeatureCollection.features[0].properties.name
    name_div.innerText = newName
    const source = map.getSource('us-states')
    source.setData(newFeatureCollection)
    map.setFilter('selected-state-fill', ['==', ['get', 'name'], newName])
    map.fitBounds(newBbox, {
        padding: 40,
        duration: 0
    })

})
document.getElementById("toggle-name").addEventListener('click', () => {
    name_div.classList.toggle('hidden')
})

document.getElementById("hint").addEventListener('click', async () => {
    const [xmin, ymin, xmax, ymax] = map.getBounds().toArray().flat()
    map.zoomOut()

    const hint_query = `
        SELECT 
            ST_AsGeoJSON(geom) AS geometry,
            * EXCLUDE (geom)
        FROM read_parquet('data.parquet')
        WHERE ST_Intersects(geom, ST_MakeEnvelope(${xmin}, ${ymin}, ${xmax}, ${ymax}))
    `

    const [hint_bbox, hint_featureCollection] = await generateFeatureCollection(hint_query)
    const source = map.getSource('us-states')
    source.setData(hint_featureCollection)
})

const [bbox, featureCollection] = await generateFeatureCollection(initial_query)
const name = featureCollection.features[0].properties.name
name_div.innerText = name

const MapConstructor = maplibregl.default?.Map || maplibregl.Map;

const map = new MapConstructor({
    container: 'map',
    attributionControl: false,
    bounds: bbox,
    fitBoundsOptions: {
        padding: 40
    },
    style: {
        version: 8,
        sources: {
            'us-states': {
                type: 'geojson',
                data: featureCollection
            }
        },
        layers: [
            {
                id: 'selected-state-fill',
                type: 'fill',
                source: 'us-states',
                filter: ['==', ['get', 'name'], name],
                paint: {
                    'fill-color': '#2563eb',
                    'fill-opacity': 0.5
                }
            },
            {
                id: 'states-outline',
                type: 'line',
                source: 'us-states',
                paint: {
                    'line-color': '#000000',
                    'line-width': 5
                }
            }
        ]
    }
});
map.dragPan.disable()
map.scrollZoom.disable()
map.addControl(new maplibregl.AttributionControl(), 'top-left')


// Release resources
// await conn.close();
// await db.terminate();
// await worker.terminate();