const bundleRehearse = require('./bundle-rehearse')
const { writeMetainfo } = require('./linux-metainfo')

// electron-builder takes a single afterPack hook; this runs each step in turn.
module.exports = async function (context) {
  await bundleRehearse(context)
  if (context.electronPlatformName === 'linux') await writeMetainfo(context)
}
