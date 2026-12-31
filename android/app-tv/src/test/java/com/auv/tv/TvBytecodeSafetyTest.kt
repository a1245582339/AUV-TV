package com.auv.tv

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.DataInputStream
import java.io.File
import java.io.InputStream
import java.util.zip.ZipFile

/**
 * JVM bytecode safety gate for `app-tv`.
 *
 * Ensures no `@Composable` function in `com.auv.tv` grows large enough to approach
 * the 256-register Android ART bytecode verifier cliff (`java.lang.VerifyError`).
 */
class TvBytecodeSafetyTest {

    private data class MethodMetrics(
        val className: String,
        val methodName: String,
        val maxLocals: Int,
        val codeLength: Int,
    )

    @Test
    fun noTvMethodExceedsSafeJvmLocalsOrBytecodeSize() {
        val anchorClass = Class.forName("com.auv.tv.TvPlayerScreenKt")
        val location = requireNotNull(anchorClass.protectionDomain?.codeSource?.location?.toURI()) {
            "Cannot resolve compiled class output location"
        }
        val codeSource = File(location)
        val allMethods = mutableListOf<MethodMetrics>()
        var classCount = 0

        if (codeSource.isDirectory) {
            val pkgDir = File(codeSource, "com/auv/tv")
            assertTrue("Expected com/auv/tv classes under $pkgDir", pkgDir.isDirectory)
            pkgDir.walkTopDown()
                .filter { it.isFile && it.extension == "class" }
                .forEach { file ->
                    classCount++
                    file.inputStream().buffered().use { allMethods += parseClassMethodMetrics(it, file.nameWithoutExtension) }
                }
        } else if (codeSource.isFile && codeSource.extension == "jar") {
            ZipFile(codeSource).use { zip ->
                val entries = zip.entries()
                while (entries.hasMoreElements()) {
                    val entry = entries.nextElement()
                    if (entry.name.startsWith("com/auv/tv/") && entry.name.endsWith(".class")) {
                        classCount++
                        zip.getInputStream(entry).buffered().use {
                            allMethods += parseClassMethodMetrics(it, entry.name)
                        }
                    }
                }
            }
        } else {
            throw AssertionError("Unexpected code source for com.auv.tv: $codeSource")
        }

        assertTrue("Expected at least 15 compiled TV classes, found $classCount", classCount >= 15)
        assertTrue("Expected compiled TV methods to inspect", allMethods.size >= 40)

        val maxLocalsLimit = 235
        val maxCodeLenLimit = 18_500
        val offenders = allMethods.filter { it.maxLocals > maxLocalsLimit || it.codeLength > maxCodeLenLimit }
            .sortedByDescending { it.maxLocals }

        if (offenders.isNotEmpty()) {
            val report = offenders.joinToString("\n") {
                "  - ${it.className}.${it.methodName}: maxLocals=${it.maxLocals} (limit $maxLocalsLimit), codeLength=${it.codeLength} (limit $maxCodeLenLimit)"
            }
            throw AssertionError(
                "Oversized JVM method(s) detected in app-tv (high risk of Android ART VerifyError >256 DEX regs):\n$report\n" +
                    "Split large @Composable screens into smaller private @Composable helpers.",
            )
        }
    }

    private fun parseClassMethodMetrics(stream: InputStream, fallbackName: String): List<MethodMetrics> {
        val results = mutableListOf<MethodMetrics>()
        val din = DataInputStream(stream)
        val magic = din.readInt()
        if (magic != 0xCAFEBABE.toInt()) return emptyList()
        din.readUnsignedShort()
        din.readUnsignedShort()

        val cpCount = din.readUnsignedShort()
        val utf8 = arrayOfNulls<String>(cpCount)
        val classNameIdx = IntArray(cpCount) { -1 }

        var i = 1
        while (i < cpCount) {
            when (val tag = din.readUnsignedByte()) {
                1 -> utf8[i] = din.readUTF()
                3, 4 -> din.skipBytes(4)
                5, 6 -> {
                    din.skipBytes(8)
                    i++
                }
                7 -> classNameIdx[i] = din.readUnsignedShort()
                8, 16, 19, 20 -> din.skipBytes(2)
                9, 10, 11, 12, 17, 18 -> din.skipBytes(4)
                15 -> din.skipBytes(3)
                else -> throw IllegalStateException("Unsupported constant pool tag $tag in $fallbackName")
            }
            i++
        }

        din.readUnsignedShort()
        val thisClass = din.readUnsignedShort()
        din.readUnsignedShort()
        val className = utf8.getOrNull(classNameIdx.getOrElse(thisClass) { -1 }) ?: fallbackName

        val ifaceCount = din.readUnsignedShort()
        din.skipBytes(ifaceCount * 2)

        val fieldCount = din.readUnsignedShort()
        repeat(fieldCount) {
            din.skipBytes(6)
            skipAttributes(din)
        }

        val methodCount = din.readUnsignedShort()
        repeat(methodCount) {
            din.readUnsignedShort()
            val nameIdx = din.readUnsignedShort()
            din.readUnsignedShort()
            val methodName = utf8.getOrNull(nameIdx) ?: "<unknown>"
            val attrCount = din.readUnsignedShort()
            repeat(attrCount) {
                val attrName = utf8.getOrNull(din.readUnsignedShort())
                val attrLen = din.readInt()
                if (attrName == "Code" && attrLen >= 8) {
                    din.readUnsignedShort()
                    val maxLocals = din.readUnsignedShort()
                    val codeLength = din.readInt()
                    results += MethodMetrics(className, methodName, maxLocals, codeLength)
                    skipExact(din, attrLen - 8)
                } else {
                    skipExact(din, attrLen)
                }
            }
        }
        return results
    }

    private fun skipAttributes(din: DataInputStream) {
        val count = din.readUnsignedShort()
        repeat(count) {
            din.readUnsignedShort()
            val len = din.readInt()
            skipExact(din, len)
        }
    }

    private fun skipExact(din: DataInputStream, bytes: Int) {
        var remaining = bytes
        while (remaining > 0) {
            val skipped = din.skipBytes(remaining)
            if (skipped <= 0) break
            remaining -= skipped
        }
    }
}
